import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { noStore } from './middleware/cache.js';
import helmet from 'helmet';
import { connectDB, closeDB } from './config/db.js';
import { ensureDefaults } from './services/defaultsService.js';
import { fixDriveCovers } from './services/coverLinkService.js';
import { refreshDiscountPrices, sweepOffers } from './services/offerService.js';
import { runMonthlyBackup } from './services/monthlyBackupService.js';
import { timingSafeEqual } from 'node:crypto';
import { initFirebaseAdmin } from './config/firebaseAdmin.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import authRoutes from './routes/auth.routes.js';
import employeesRoutes from './routes/employees.routes.js';
import settingsRoutes from './routes/settings.routes.js';
import auditRoutes from './routes/audit.routes.js';
import booksRoutes from './routes/books.routes.js';
import catalogRoutes from './routes/catalog.routes.js';
import customersRoutes from './routes/customers.routes.js';
import suppliersRoutes from './routes/suppliers.routes.js';
import purchasesRoutes from './routes/purchases.routes.js';
import supplierPaymentsRoutes from './routes/supplierPayments.routes.js';
import backupRoutes from './routes/backup.routes.js';
import inventoryRoutes from './routes/inventory.routes.js';
import ordersRoutes from './routes/orders.routes.js';
import posRoutes from './routes/pos.routes.js';
import invoicesRoutes from './routes/invoices.routes.js';
import paymentsRoutes from './routes/payments.routes.js';
import returnsRoutes from './routes/returns.routes.js';
import expensesRoutes from './routes/expenses.routes.js';
import accountsRoutes from './routes/accounts.routes.js';
import reportsRoutes from './routes/reports.routes.js';
import supportRoutes from './routes/support.routes.js';
import uploadsRoutes from './routes/uploads.routes.js';
import featuresRoutes from './routes/features.routes.js';
import quotationsRoutes from './routes/quotations.routes.js';
import employeeAuthRoutes from './routes/employeeAuth.routes.js';
import bannersRoutes from './routes/banners.routes.js';
import roleTemplatesRoutes from './routes/roleTemplates.routes.js';
import productionRoutes from './routes/production.routes.js';
import migrationRoutes from './routes/migration.routes.js';

const app = express();
app.set('trust proxy', 1); // behind Vercel's proxy

const origins = (process.env.CLIENT_URL || 'http://localhost:5173').split(',').map((s) => s.trim());
app.use(helmet());
app.use(cors({ origin: origins, credentials: true }));
app.use('/api', noStore); // default: never cache API data; public routes opt in below
// Firebase + MongoDB are set up once per server instance and reused (serverless instances stay warm between requests)
let ready;
const getReady = () => {
  if (!ready) {
    const step = async (check, fn) => { try { await fn(); } catch (e) { e.check = check; throw e; } };
    ready = (async () => {
      await step('firebase', async () => initFirebaseAdmin());
      await step('database', () => connectDB());
      await step('database', () => ensureDefaults());
      await step('database', () => fixDriveCovers());
      await step('database', () => refreshDiscountPrices());
    })();
    ready.catch(() => { ready = undefined; }); // retry on the next request
  }
  return ready;
};
app.get('/health/ready', async (_req, res) => {
  try { await getReady(); res.json({ status: 'ok', db: 'connected' }); } catch (e) {
    console.error('Startup check failed:', e.check || '', e.message);
    // say WHICH part failed (never the secret values) so the fix is obvious
    const hint = {
      firebase: 'Firebase is not set up: FIREBASE_SERVICE_ACCOUNT_JSON is missing, or it is not the full service-account JSON on one line.',
      database: 'Cannot reach MongoDB: check MONGODB_URI (user, password, host), and in Atlas -> Network Access allow 0.0.0.0/0.',
    }[e.check];
    res.status(503).json({ status: 'error', check: e.check || 'unknown', message: hint || 'Server is not ready. Check environment variables and database access.' });
  }
});
app.use('/api', async (_req, res, next) => {
  try { await getReady(); next(); } catch (e) { console.error('Startup failed:', e.message); res.status(503).json({ message: 'Server is not ready. Please try again shortly.' }); }
});

// Called once a day by the host's scheduler (vercel.json). CRON_SECRET proves it is the scheduler.
app.get('/api/cron/monthly-backup', async (req, res) => {
  const want = Buffer.from(`Bearer ${process.env.CRON_SECRET || ''}`);
  const got = Buffer.from(String(req.headers.authorization || ''));
  if (!process.env.CRON_SECRET || got.length !== want.length || !timingSafeEqual(got, want)) return res.status(401).json({ message: 'Not allowed' });
  res.json(await runMonthlyBackup().catch(() => ({ sent: false, reason: 'failed' })));
});

// the upload route needs a bigger body limit, so it is mounted BEFORE the global 1 MB parser
app.use('/api/uploads', express.json({ limit: '4400kb' }), uploadsRoutes); // Vercel rejects request bodies over 4.5 MB
app.use('/api/backup', express.json({ limit: '4400kb' }), backupRoutes); // restore pieces are bigger than 1 MB
app.use('/api', sweepOffers);
app.use('/api/books/import', express.json({ limit: '4400kb' })); // the Excel file travels as base64
app.use(express.json({ limit: '1mb' }));

app.get('/', (_req, res) => res.json({ name: 'Islam House Publications API', status: 'ok' }));
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

app.use('/api/auth', authRoutes);
app.use('/api/employee-auth', employeeAuthRoutes);
app.use('/api/employees', employeesRoutes);
app.use('/api/features', featuresRoutes);
app.use('/api/quotations', quotationsRoutes);
app.use('/api/banners', bannersRoutes);
app.use('/api/role-templates', roleTemplatesRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/audit-logs', auditRoutes);
app.use('/api/books', booksRoutes);
app.use('/api/catalog', catalogRoutes);
app.use('/api/customers', customersRoutes);
app.use('/api/suppliers', suppliersRoutes);
app.use('/api/purchases', purchasesRoutes);
app.use('/api/supplier-payments', supplierPaymentsRoutes);
app.use('/api/production', productionRoutes);
app.use('/api/migration', migrationRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/orders', ordersRoutes);
app.use('/api/pos', posRoutes);
app.use('/api/invoices', invoicesRoutes);
app.use('/api/payments', paymentsRoutes);
app.use('/api/returns', returnsRoutes);
app.use('/api/expenses', expensesRoutes);
app.use('/api/accounts', accountsRoutes);
app.use('/api/reports', reportsRoutes);
app.use('/api/support', supportRoutes);

app.use(notFound);
app.use(errorHandler);

export default app; // Vercel runs this app as a serverless function

// Local / normal server: listen on a port. On Vercel (VERCEL=1) the platform handles requests, so we do not listen.
if (!process.env.VERCEL) {
  const port = process.env.PORT || 5000;
  getReady()
    .then(() => {
      const server = app.listen(port, () => console.log(`API running on http://localhost:${port}`));
      // a normal server has no outside scheduler: look every hour (it sends once a month)
      const monthly = () => runMonthlyBackup().catch((e) => console.error('Monthly backup:', e.message));
      setTimeout(monthly, 30000).unref();
      setInterval(monthly, 3600000).unref();
      const shutdown = () => server.close(async () => { await closeDB(); process.exit(0); });
      process.on('SIGINT', shutdown);
      process.on('SIGTERM', shutdown);
    })
    .catch((err) => { console.error('Failed to start server:', err); process.exit(1); });
}
