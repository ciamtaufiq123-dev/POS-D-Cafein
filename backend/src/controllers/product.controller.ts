import fs from 'fs';
import { Request, Response } from 'express';
import { Prisma } from '@prisma/client';
import { prisma } from '../config/db';

const cleanupUploadedFile = (file?: Express.Multer.File) => {
    if (file?.path) {
        fs.promises.unlink(file.path).catch(() => undefined);
    }
};

// 1. Ambil semua kategori (untuk dropdown & filter tab)
export const getCategories = async (_req: Request, res: Response): Promise<void> => {
    try {
        const categories = await prisma.category.findMany({
            orderBy: { name: 'asc' },
        });
        res.json({ data: categories });
    } catch {
        res.status(500).json({ message: 'Gagal mengambil data kategori' });
    }
};

// 2. Ambil semua produk (bisa difilter per kategori atau pencarian nama)
export const getProducts = async (req: Request, res: Response): Promise<void> => {
    try {
        const { categoryId, search, includeUnavailable } = req.query;
        const showUnavailable =
            includeUnavailable === 'true' && req.user?.role === 'ADMIN';

        const products = await prisma.product.findMany({
            where: {
                ...(showUnavailable ? {} : { isAvailable: true }),
                ...(categoryId ? { categoryId: String(categoryId) } : {}),
                ...(search
                    ? { name: { contains: String(search), mode: 'insensitive' } }
                    : {}),
            },
            include: { category: true },
            orderBy: { createdAt: 'desc' },
        });

        res.json({ data: products });
    } catch {
        res.status(500).json({ message: 'Gagal mengambil data produk' });
    }
};

// 3. Tambah produk baru + Upload Gambar (Khusus ADMIN)
export const createProduct = async (req: Request, res: Response): Promise<void> => {
    try {
        const { name, price, stock, categoryId, isAvailable } = req.body;
        const imageUrl = req.file ? `/uploads/${req.file.filename}` : null;

        const product = await prisma.product.create({
            data: {
                name,
                price: Number(price),
                stock: Number(stock),
                categoryId,
                imageUrl,
                isAvailable: isAvailable !== undefined ? Boolean(isAvailable) : true,
            },
            include: { category: true },
        });

        res.status(201).json({
            message: 'Produk berhasil ditambahkan',
            data: product,
        });
    } catch (error) {
        cleanupUploadedFile(req.file);
        console.error('Create product error:', error);
        res.status(500).json({ message: 'Gagal menambahkan produk' });
    }
};

// 4. Update produk + Gambar (Khusus ADMIN)
export const updateProduct = async (req: Request, res: Response): Promise<void> => {
    try {
        const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;
        const { name, price, stock, categoryId, isAvailable } = req.body;

        const existing = await prisma.product.findUnique({ where: { id } });
        if (!existing) {
            cleanupUploadedFile(req.file);
            res.status(404).json({ message: 'Produk tidak ditemukan' });
            return;
        }

        const imageUrl = req.file ? `/uploads/${req.file.filename}` : existing.imageUrl;

        const updated = await prisma.product.update({
            where: { id },
            data: {
                name: name ?? existing.name,
                price: price !== undefined ? Number(price) : existing.price,
                stock: stock !== undefined ? Number(stock) : existing.stock,
                categoryId: categoryId ?? existing.categoryId,
                imageUrl,
                isAvailable:
                    isAvailable !== undefined
                        ? isAvailable === 'true' || isAvailable === true
                        : existing.isAvailable,
            },
            include: { category: true },
        });

        res.json({
            message: 'Produk berhasil diperbarui',
            data: updated,
        });
    } catch (error) {
        cleanupUploadedFile(req.file);
        console.error('Update product error:', error);
        res.status(500).json({ message: 'Gagal memperbarui produk' });
    }
};

// 5. Hapus produk (Khusus ADMIN)
export const deleteProduct = async (req: Request, res: Response): Promise<void> => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] : req.params.id;

    try {
        await prisma.product.delete({ where: { id } });
        res.json({ message: 'Produk berhasil dihapus permanen' });
    } catch (error) {
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
            if (error.code === 'P2025') {
                res.status(404).json({ message: 'Produk tidak ditemukan' });
                return;
            }
            if (error.code === 'P2003') {
                try {
                    await prisma.product.update({
                        where: { id },
                        data: { isAvailable: false, stock: 0 },
                    });
                    res.json({
                        message: 'Produk berhasil dihapus dari katalog',
                    });
                    return;
                } catch (softDeleteError) {
                    console.error('Soft delete product error:', softDeleteError);
                }
            }
        }
        console.error('Delete product error:', error);
        res.status(500).json({ message: 'Gagal menghapus produk' });
    }
};