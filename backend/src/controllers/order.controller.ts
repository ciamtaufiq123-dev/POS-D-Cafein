import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/db';
import { CreateOrderInput } from '../schemas/order.schema';
import { snap } from '../utils/midtrans';

class OrderHttpError extends Error {
    status: number;
    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

const formatLocalDateKey = (date: Date): string => {
    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
};

export const createOrder = async (req: Request, res: Response): Promise<void> => {
    try {
        const { customerName, paymentMethod, amountPaid, items } = req.body as CreateOrderInput;
        const cashierId = req.user!.id;

        const aggregatedQuantities = new Map<string, number>();
        for (const item of items) {
            aggregatedQuantities.set(
                item.productId,
                (aggregatedQuantities.get(item.productId) ?? 0) + item.quantity
            );
        }

        const productIds = Array.from(aggregatedQuantities.keys());
        const products = await prisma.product.findMany({
            where: { id: { in: productIds } },
        });

        let totalAmount = 0;
        const orderItemsData: Array<{
            productId: string;
            name: string;
            quantity: number;
            priceAtTime: number;
            subtotal: number;
        }> = [];

        for (const [productId, quantity] of aggregatedQuantities.entries()) {
            const product = products.find((p) => p.id === productId);
            if (!product) {
                res.status(404).json({
                    message: 'Produk tidak ditemukan',
                });
                return;
            }
            if (!product.isAvailable) {
                res.status(400).json({
                    message: `Produk ${product.name} sedang tidak tersedia`,
                });
                return;
            }
            if (product.stock < quantity) {
                res.status(400).json({
                    message: `Stok ${product.name} tidak cukup, (Sisa: ${product.stock})`,
                });
                return;
            }

            const subtotal = product.price * quantity;
            totalAmount += subtotal;

            orderItemsData.push({
                productId: product.id,
                name: product.name,
                quantity,
                priceAtTime: product.price,
                subtotal,
            });
        }

        if (paymentMethod === 'CASH') {
            if (amountPaid === undefined || amountPaid < totalAmount) {
                res.status(400).json({
                    message: `Uang tunai (Rp ${amountPaid || 0}) kurang dari total tagihan (Rp ${totalAmount})`,
                });
                return;
            }
        }

        const orderNumber = `INV-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;

        if (paymentMethod === 'CASH') {
            const changeAmount = amountPaid! - totalAmount;

            const order = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
                for (const item of orderItemsData) {
                    const updated = await tx.product.updateMany({
                        where: {
                            id: item.productId,
                            isAvailable: true,
                            stock: { gte: item.quantity },
                        },
                        data: { stock: { decrement: item.quantity } },
                    });

                    if (updated.count === 0) {
                        throw new OrderHttpError(
                            400,
                            `Stok ${item.name} tidak mencukupi atau produk tidak tersedia`
                        );
                    }
                }

                return await tx.order.create({
                    data: {
                        orderNumber,
                        customerName: customerName?.trim() || 'Pelanggan Umum',
                        totalAmount,
                        paymentMethod: 'CASH',
                        paymentStatus: 'PAID',
                        amountPaid: amountPaid!,
                        changeAmount,
                        cashierId,
                        items: {
                            create: orderItemsData.map((i) => ({
                                productId: i.productId,
                                quantity: i.quantity,
                                priceAtTime: i.priceAtTime,
                                subtotal: i.subtotal,
                            })),
                        },
                    },
                    include: {
                        items: { include: { product: true } },
                        cashier: { select: { name: true } },
                    },
                });
            });

            res.status(201).json({
                message: 'Transaksi tunai berhasil',
                data: order,
            });
            return;
        }

        const parameter = {
            transaction_details: {
                order_id: orderNumber,
                gross_amount: totalAmount,
            },
            customer_details: {
                first_name: customerName?.trim() || "Pelanggan D'Cafein",
            },
            item_details: orderItemsData.map((item) => ({
                id: item.productId,
                price: item.priceAtTime,
                quantity: item.quantity,
                name: item.name.substring(0, 50),
            })),
            callbacks: {
                finish: 'http://localhost:5173/pos',
                unfinish: 'http://localhost:5173/pos',
                error: 'http://localhost:5173/pos',
            },
        };

        const transaction = await snap.createTransaction(parameter);
        const snapToken: string = transaction.token;

        const order = await prisma.order.create({
            data: {
                orderNumber,
                customerName: customerName?.trim() || 'Pelanggan Umum',
                totalAmount,
                paymentMethod: 'MIDTRANS',
                paymentStatus: 'PENDING',
                snapToken,
                cashierId,
                items: {
                    create: orderItemsData.map((i) => ({
                        productId: i.productId,
                        quantity: i.quantity,
                        priceAtTime: i.priceAtTime,
                        subtotal: i.subtotal,
                    })),
                },
            },
            include: {
                items: { include: { product: true } },
                cashier: { select: { name: true } },
            },
        });

        res.status(201).json({
            message: 'Token Midtrans sandbox berhasil dibuat',
            data: order,
            snapToken,
        });
    } catch (error) {
        if (error instanceof OrderHttpError) {
            res.status(error.status).json({ message: error.message });
            return;
        }
        console.error('Create order error:', error);
        res.status(500).json({
            message: 'Gagal memproses transaksi',
        });
    }
};

export const confirmMidtransPayment = async (req: Request, res: Response): Promise<void> => {
    try {
        const id = String(req.params.id);

        const existingOrder = await prisma.order.findUnique({
            where: { id },
            include: {
                items: { include: { product: true } },
                cashier: { select: { name: true } },
            },
        });

        if (!existingOrder) {
            res.status(404).json({
                message: 'Pesanan tidak ditemukan',
            });
            return;
        }

        if (existingOrder.paymentMethod !== 'MIDTRANS') {
            res.status(400).json({
                message: 'Hanya pesanan Midtrans yang dapat dikonfirmasi melalui endpoint ini',
            });
            return;
        }

        if (existingOrder.paymentStatus === 'FAILED') {
            res.status(400).json({
                message: 'Pesanan yang gagal/dibatalkan tidak dapat dikonfirmasi',
            });
            return;
        }

        if (existingOrder.paymentStatus === 'PAID') {
            res.json({ message: 'Pesanan sudah berstatus LUNAS', data: existingOrder });
            return;
        }

        const itemQuantities = new Map<string, { quantity: number; name: string }>();
        for (const item of existingOrder.items) {
            const current = itemQuantities.get(item.productId);
            itemQuantities.set(item.productId, {
                quantity: (current?.quantity ?? 0) + item.quantity,
                name: item.product?.name || 'Produk',
            });
        }

        const updateOrder = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
            // Kunci agar hanya memproses jika status saat ini masih PENDING
            const lock = await tx.order.updateMany({
                where: { id: existingOrder.id, paymentStatus: 'PENDING' },
                data: {
                    paymentStatus: 'PAID',
                    amountPaid: existingOrder.totalAmount,
                    changeAmount: 0,
                },
            });

            // Hanya kurangi stok jika status baru saja berubah dari PENDING ke PAID
            if (lock.count > 0) {
                for (const [productId, info] of itemQuantities.entries()) {
                    const updated = await tx.product.updateMany({
                        where: {
                            id: productId,
                            stock: { gte: info.quantity },
                        },
                        data: { stock: { decrement: info.quantity } },
                    });

                    if (updated.count === 0) {
                        throw new OrderHttpError(
                            400,
                            `Stok ${info.name} tidak mencukupi untuk menyelesaikan pembayaran`
                        );
                    }
                }
            }

            return await tx.order.findUnique({
                where: { id: existingOrder.id },
                include: {
                    items: { include: { product: true } },
                    cashier: { select: { name: true } },
                },
            });
        });

        res.json({
            message: 'Pembayaran berhasil di konfirmasi',
            data: updateOrder,
        });
    } catch (error) {
        if (error instanceof OrderHttpError) {
            res.status(error.status).json({ message: error.message });
            return;
        }
        console.error('Confirm payment error:', error);
        res.status(500).json({ message: 'Gagal mengonfirmasi pembayaran' });
    }
};

export const getOrders = async (_req: Request, res: Response): Promise<void> => {
    try {
        const orders = await prisma.order.findMany({
            include: {
                cashier: { select: { id: true, name: true, role: true } },
                items: { include: { product: { select: { name: true, imageUrl: true } } } },
            },
            orderBy: { createdAt: 'desc' },
        });

        res.json({ data: orders });
    } catch {
        res.status(500).json({
            message: 'Gagal mengambil riwayat transaksi',
        });
    }
};

export const getDashboardSummary = async (_req: Request, res: Response): Promise<void> => {
    try {
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate());

        const sevenDaysAgo = new Date(startOfToday);
        sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 6);

        const paidOrders = await prisma.order.findMany({
            where: {
                paymentStatus: 'PAID',
                createdAt: { gte: sevenDaysAgo },
            },
            include: { items: true },
        });

        const todayOrdersList = paidOrders.filter((o) => o.createdAt >= startOfToday);
        const todayRevenue = todayOrdersList.reduce((sum, o) => sum + o.totalAmount, 0);
        const todayOrderCount = todayOrdersList.length;
        const todayItemsSold = todayOrdersList.reduce(
            (sum, o) => sum + o.items.reduce((acc, item) => acc + item.quantity, 0),
            0
        );

        const dayNames = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'];
        const revenueChart = Array.from({ length: 7 }).map((_, index) => {
            const targetDate = new Date(sevenDaysAgo);
            targetDate.setDate(sevenDaysAgo.getDate() + index);
            const nextDate = new Date(targetDate);
            nextDate.setDate(targetDate.getDate() + 1);

            const dailyTotal = paidOrders
                .filter((o) => o.createdAt >= targetDate && o.createdAt < nextDate)
                .reduce((sum, o) => sum + o.totalAmount, 0);

            return {
                date: formatLocalDateKey(targetDate),
                day: dayNames[targetDate.getDay()],
                revenue: dailyTotal,
            };
        });

        const cashCount = paidOrders.filter((o) => o.paymentMethod === 'CASH').length;
        const midtransCount = paidOrders.filter((o) => o.paymentMethod === 'MIDTRANS').length;

        res.json({
            data: {
                todayRevenue,
                todayOrderCount,
                todayItemsSold,
                revenueChart,
                paymentMethodChart: [
                    { name: 'Tunai (Cash)', value: cashCount },
                    { name: 'MidTrans Sanbox', value: midtransCount },
                ],
            },
        });
    } catch (error) {
        console.error('Summary error:', error);
        res.status(500).json({
            message: 'Gagal mengambil statistik laporan',
        });
    }
};