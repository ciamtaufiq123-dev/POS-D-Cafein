import { z } from 'zod';

const booleanFromInput = z.preprocess((val) => {
    if (val === 'true') return true;
    if (val === 'false') return false;
    return val;
}, z.boolean());

export const productSchema = z.object({
    name: z.string().trim().min(2, 'Nama produk minimal 2 karakter'),
    price: z.coerce.number().int('Harga harus berupa bilangan bulat').min(1000, 'Harga minimal Rp 1.000'),
    stock: z.coerce.number().int('Stok harus berupa bilangan bulat').min(0, 'Stok tidak boleh minus'),
    categoryId: z.string().uuid('ID Kategori tidak valid'),
    isAvailable: booleanFromInput.optional(),
});

export const updateProductSchema = productSchema.partial();