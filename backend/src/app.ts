import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import multer from 'multer';
import path from 'path';
import authRoutes from './routes/auth.routes';
import productRoutes from './routes/product.routes';
import orderRoutes from './routes/order.routes';

const app = express();

app.use(cors());
app.use(express.json());
app.use('/uploads', express.static(path.join(__dirname, '../uploads')));

app.use('/api/auth', authRoutes);
app.use('/api/products', productRoutes);
app.use('/api/orders', orderRoutes);

app.get('/api/health', (req, res) => {
    res.json({ status: 'OK', message: 'server POS D\'cafein berjalan lancar!' });
});

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
        const message =
            err.code === 'LIMIT_FILE_SIZE'
                ? 'Ukuran file gambar maksimal 5MB'
                : err.message;
        res.status(400).json({ message });
        return;
    }

    if (err instanceof SyntaxError && 'body' in err) {
        res.status(400).json({ message: 'Format JSON tidak valid' });
        return;
    }

    if (err instanceof Error) {
        if (err.message.includes('Format gambar harus')) {
            res.status(400).json({ message: err.message });
            return;
        }
        console.error('Unhandled error:', err);
    }

    res.status(500).json({ message: 'Terjadi kesalahan pada server' });
});

export default app;