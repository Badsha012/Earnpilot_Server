import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { ObjectId } from 'mongodb';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getCollections, connectDb, isUsingMemoryDb } from './lib/db.js';
import { requireAuth, requireRole } from './middleware/auth.js';

const app = express();
const port = process.env.PORT || 5000;

const allowedOrigins = new Set([
  process.env.CLIENT_URL || 'http://localhost:5173',
  'http://localhost:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5173',
  'http://127.0.0.1:5174'
]);

app.use(cors({
  origin(origin, callback) {
    const isLocalDev = /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin || '');
    if (!origin || allowedOrigins.has(origin) || isLocalDev) return callback(null, true);
    return callback(new Error(`CORS blocked origin: ${origin}`));
  },
  credentials: true
}));
app.use(express.json({ limit: '2mb' }));
app.use(morgan('dev'));

const signToken = (user) =>
  jwt.sign({ email: user.email, role: user.role, name: user.name }, process.env.JWT_SECRET, { expiresIn: '7d' });

const publicUser = (user) => {
  const { passwordHash, ...safe } = user;
  return safe;
};

async function seedAdmin() {
  const { users } = getCollections();
  const adminEmail = process.env.ADMIN_EMAIL || 'admin@earnpilot.dev';
  const exists = await users.findOne({ email: adminEmail });
  if (exists) return;
  const passwordHash = await bcrypt.hash(process.env.ADMIN_PASSWORD || 'Admin@12345', 10);
  await users.insertOne({
    name: 'Platform Admin',
    email: adminEmail,
    photo: 'https://images.unsplash.com/photo-1560250097-0b93528c311a?q=80&w=400&auto=format&fit=crop',
    passwordHash,
    role: 'Admin',
    coin: 0,
    createdAt: new Date()
  });
}

async function seedDemoData() {
  const { users, tasks } = getCollections();
  const userCount = await users.countDocuments();
  const taskCount = await tasks.countDocuments();
  const workerPassword = await bcrypt.hash('Worker@12345', 10);
  const buyerPassword = await bcrypt.hash('Buyer@12345', 10);

  if (userCount < 3) {
    const demoUsers = [
      {
        name: 'Demo Worker',
        email: 'worker@earnpilot.dev',
        photo: 'https://images.unsplash.com/photo-1494790108377-be9c29b29330?q=80&w=400&auto=format&fit=crop',
        passwordHash: workerPassword,
        role: 'Worker',
        coin: 220,
        createdAt: new Date()
      },
      {
        name: 'Demo Buyer',
        email: 'buyer@earnpilot.dev',
        photo: 'https://images.unsplash.com/photo-1556157382-97eda2d62296?q=80&w=400&auto=format&fit=crop',
        passwordHash: buyerPassword,
        role: 'Buyer',
        coin: 1200,
        createdAt: new Date()
      }
    ];
    for (const user of demoUsers) {
      const exists = await users.findOne({ email: user.email });
      if (!exists) await users.insertOne(user);
    }
  }

  if (taskCount === 0) {
    const buyer = await users.findOne({ email: 'buyer@earnpilot.dev' });
    const demoTasks = [
      {
        title: 'Watch a product video and write a useful comment',
        detail: 'Open the product video, watch it fully, like it, and write a relevant comment about the main feature.',
        requiredWorkers: 18,
        payableAmount: 8,
        completionDate: '2026-08-15',
        submissionInfo: 'Submit your profile name and a screenshot of your comment.',
        image: 'https://images.unsplash.com/photo-1611162616475-46b635cb6868?q=80&w=900&auto=format&fit=crop',
        buyerName: buyer?.name || 'Demo Buyer',
        buyerEmail: buyer?.email || 'buyer@earnpilot.dev',
        createdAt: new Date()
      },
      {
        title: 'Install an app and share first impression feedback',
        detail: 'Install the app, explore onboarding, and write three practical points about your first experience.',
        requiredWorkers: 12,
        payableAmount: 12,
        completionDate: '2026-08-21',
        submissionInfo: 'Submit your device name, app screenshot, and short feedback.',
        image: 'https://images.unsplash.com/photo-1512941937669-90a1b58e7e9c?q=80&w=900&auto=format&fit=crop',
        buyerName: buyer?.name || 'Demo Buyer',
        buyerEmail: buyer?.email || 'buyer@earnpilot.dev',
        createdAt: new Date()
      },
      {
        title: 'Visit a website and report navigation issues',
        detail: 'Browse the homepage, pricing page, and contact page. Report anything confusing or broken.',
        requiredWorkers: 20,
        payableAmount: 6,
        completionDate: '2026-08-30',
        submissionInfo: 'Submit the pages you visited and one screenshot.',
        image: 'https://images.unsplash.com/photo-1460925895917-afdab827c52f?q=80&w=900&auto=format&fit=crop',
        buyerName: buyer?.name || 'Demo Buyer',
        buyerEmail: buyer?.email || 'buyer@earnpilot.dev',
        createdAt: new Date()
      }
    ];
    for (const task of demoTasks) await tasks.insertOne(task);
  }

  if (isUsingMemoryDb()) {
    console.log('Demo logins: admin@earnpilot.dev / Admin@12345, buyer@earnpilot.dev / Buyer@12345, worker@earnpilot.dev / Worker@12345');
  }
}

app.get('/health', (_req, res) => res.json({ ok: true, name: 'EarnPilot API' }));

app.post('/auth/register', async (req, res) => {
  const { name, email, photo, password, role } = req.body;
  if (!name || !email || !password || !['Worker', 'Buyer'].includes(role)) {
    return res.status(400).json({ message: 'Valid name, email, password and role are required.' });
  }
  if (!/^\S+@\S+\.\S+$/.test(email) || password.length < 8 || !/[A-Z]/.test(password) || !/\d/.test(password)) {
    return res.status(400).json({ message: 'Use a valid email and a strong password with 8 characters, a capital letter and a number.' });
  }
  const { users } = getCollections();
  const normalizedEmail = email.toLowerCase();
  const exists = await users.findOne({ email: normalizedEmail });
  if (exists) return res.status(409).json({ message: 'This email is already registered.' });
  const passwordHash = await bcrypt.hash(password, 10);
  const user = {
    name,
    email: normalizedEmail,
    photo: photo || `https://ui-avatars.com/api/?name=${encodeURIComponent(name)}&background=0f766e&color=fff`,
    passwordHash,
    role,
    coin: role === 'Worker' ? 10 : 50,
    createdAt: new Date()
  };
  await users.insertOne(user);
  res.status(201).json({ token: signToken(user), user: publicUser(user) });
});

app.post('/auth/login', async (req, res) => {
  const { email, password } = req.body;
  const { users } = getCollections();
  const user = await users.findOne({ email: String(email || '').toLowerCase() });
  if (!user || !(await bcrypt.compare(password || '', user.passwordHash))) {
    return res.status(401).json({ message: 'Incorrect email or password.' });
  }
  res.json({ token: signToken(user), user: publicUser(user) });
});

app.post('/auth/google', async (req, res) => {
  const { name, email, photo, role = 'Worker' } = req.body;
  const { users } = getCollections();
  const normalizedEmail = String(email || '').toLowerCase();
  if (!normalizedEmail) return res.status(400).json({ message: 'Google email is required.' });
  let user = await users.findOne({ email: normalizedEmail });
  if (!user) {
    user = {
      name: name || 'Google User',
      email: normalizedEmail,
      photo: photo || `https://ui-avatars.com/api/?name=${encodeURIComponent(name || 'Google User')}`,
      passwordHash: await bcrypt.hash(`${normalizedEmail}-${Date.now()}`, 10),
      role: ['Worker', 'Buyer'].includes(role) ? role : 'Worker',
      coin: role === 'Buyer' ? 50 : 10,
      createdAt: new Date()
    };
    await users.insertOne(user);
  }
  res.json({ token: signToken(user), user: publicUser(user) });
});

app.get('/me', requireAuth, async (req, res) => {
  const { users } = getCollections();
  const user = await users.findOne({ email: req.user.email });
  res.json(publicUser(user));
});

app.get('/users/top-workers', async (_req, res) => {
  const { users } = getCollections();
  const data = await users.find({ role: 'Worker' }).sort({ coin: -1 }).limit(6).project({ passwordHash: 0 }).toArray();
  res.json(data);
});

app.get('/users', requireAuth, requireRole('Admin'), async (_req, res) => {
  const { users } = getCollections();
  res.json(await users.find().project({ passwordHash: 0 }).sort({ createdAt: -1 }).toArray());
});

app.patch('/users/:email/role', requireAuth, requireRole('Admin'), async (req, res) => {
  const { users } = getCollections();
  await users.updateOne({ email: req.params.email }, { $set: { role: req.body.role } });
  res.json({ ok: true });
});

app.delete('/users/:email', requireAuth, requireRole('Admin'), async (req, res) => {
  const { users } = getCollections();
  await users.deleteOne({ email: req.params.email });
  res.json({ ok: true });
});

app.get('/tasks', requireAuth, async (req, res) => {
  const { tasks } = getCollections();
  const filter = req.user.role === 'Worker' ? { requiredWorkers: { $gt: 0 } } : {};
  res.json(await tasks.find(filter).sort({ completionDate: 1 }).toArray());
});

app.get('/tasks/mine', requireAuth, requireRole('Buyer'), async (req, res) => {
  const { tasks } = getCollections();
  res.json(await tasks.find({ buyerEmail: req.user.email }).sort({ completionDate: -1 }).toArray());
});

app.get('/tasks/:id', requireAuth, async (req, res) => {
  const { tasks } = getCollections();
  const task = await tasks.findOne({ _id: new ObjectId(req.params.id) });
  if (!task) return res.status(404).json({ message: 'Task not found.' });
  res.json(task);
});

app.post('/tasks', requireAuth, requireRole('Buyer'), async (req, res) => {
  const { users, tasks } = getCollections();
  const buyer = await users.findOne({ email: req.user.email });
  const requiredWorkers = Number(req.body.requiredWorkers);
  const payableAmount = Number(req.body.payableAmount);
  const total = requiredWorkers * payableAmount;
  if (!requiredWorkers || !payableAmount || total > buyer.coin) {
    return res.status(400).json({ message: 'Not available Coin. Purchase Coin.' });
  }
  const task = {
    title: req.body.title,
    detail: req.body.detail,
    requiredWorkers,
    payableAmount,
    completionDate: req.body.completionDate,
    submissionInfo: req.body.submissionInfo,
    image: req.body.image,
    buyerName: buyer.name,
    buyerEmail: buyer.email,
    createdAt: new Date()
  };
  await tasks.insertOne(task);
  await users.updateOne({ email: buyer.email }, { $inc: { coin: -total } });
  res.status(201).json(task);
});

app.patch('/tasks/:id', requireAuth, requireRole('Buyer'), async (req, res) => {
  const { tasks } = getCollections();
  await tasks.updateOne(
    { _id: new ObjectId(req.params.id), buyerEmail: req.user.email },
    { $set: { title: req.body.title, detail: req.body.detail, submissionInfo: req.body.submissionInfo } }
  );
  res.json({ ok: true });
});

app.delete('/tasks/:id', requireAuth, async (req, res) => {
  const { tasks, users } = getCollections();
  const filter = { _id: new ObjectId(req.params.id) };
  if (req.user.role === 'Buyer') filter.buyerEmail = req.user.email;
  const task = await tasks.findOne(filter);
  if (!task) return res.status(404).json({ message: 'Task not found.' });
  if (req.user.role === 'Buyer') {
    await users.updateOne({ email: req.user.email }, { $inc: { coin: task.requiredWorkers * task.payableAmount } });
  }
  await tasks.deleteOne(filter);
  res.json({ ok: true });
});

app.post('/submissions', requireAuth, requireRole('Worker'), async (req, res) => {
  const { tasks, submissions, notifications } = getCollections();
  const task = await tasks.findOne({ _id: new ObjectId(req.body.taskId), requiredWorkers: { $gt: 0 } });
  if (!task) return res.status(404).json({ message: 'Task is not available.' });
  const submission = {
    taskId: task._id.toString(),
    taskTitle: task.title,
    payableAmount: task.payableAmount,
    workerEmail: req.user.email,
    workerName: req.user.name,
    buyerName: task.buyerName,
    buyerEmail: task.buyerEmail,
    submissionDetails: req.body.submissionDetails,
    status: 'pending',
    currentDate: new Date()
  };
  await submissions.insertOne(submission);
  await tasks.updateOne({ _id: task._id }, { $inc: { requiredWorkers: -1 } });
  await notifications.insertOne({
    message: `${req.user.name} submitted proof for ${task.title}`,
    toEmail: task.buyerEmail,
    actionRoute: '/dashboard/buyer-home',
    time: new Date()
  });
  res.status(201).json(submission);
});

app.get('/submissions/mine', requireAuth, requireRole('Worker'), async (req, res) => {
  const { submissions } = getCollections();
  const page = Math.max(Number(req.query.page || 1), 1);
  const limit = 8;
  const filter = { workerEmail: req.user.email };
  const [items, total] = await Promise.all([
    submissions.find(filter).sort({ currentDate: -1 }).skip((page - 1) * limit).limit(limit).toArray(),
    submissions.countDocuments(filter)
  ]);
  res.json({ items, total, page, pages: Math.ceil(total / limit) || 1 });
});

app.get('/submissions/review', requireAuth, requireRole('Buyer'), async (req, res) => {
  const { submissions } = getCollections();
  res.json(await submissions.find({ buyerEmail: req.user.email, status: 'pending' }).sort({ currentDate: -1 }).toArray());
});

app.get('/submissions/approved', requireAuth, requireRole('Worker'), async (req, res) => {
  const { submissions } = getCollections();
  res.json(await submissions.find({ workerEmail: req.user.email, status: 'approved' }).sort({ currentDate: -1 }).toArray());
});

app.patch('/submissions/:id/status', requireAuth, requireRole('Buyer'), async (req, res) => {
  const { submissions, users, tasks, notifications } = getCollections();
  const submission = await submissions.findOne({ _id: new ObjectId(req.params.id), buyerEmail: req.user.email });
  if (!submission) return res.status(404).json({ message: 'Submission not found.' });
  const approved = req.body.status === 'approved';
  await submissions.updateOne({ _id: submission._id }, { $set: { status: approved ? 'approved' : 'rejected' } });
  if (approved) {
    await users.updateOne({ email: submission.workerEmail }, { $inc: { coin: submission.payableAmount } });
  } else {
    await tasks.updateOne({ _id: new ObjectId(submission.taskId) }, { $inc: { requiredWorkers: 1 } });
  }
  await notifications.insertOne({
    message: approved
      ? `You earned ${submission.payableAmount} coins from ${submission.buyerName} for ${submission.taskTitle}`
      : `${submission.buyerName} rejected your submission for ${submission.taskTitle}`,
    toEmail: submission.workerEmail,
    actionRoute: '/dashboard/worker-home',
    time: new Date()
  });
  res.json({ ok: true });
});

app.post('/payments', requireAuth, requireRole('Buyer'), async (req, res) => {
  const { payments, users } = getCollections();
  const coins = Number(req.body.coins);
  const dollars = Number(req.body.dollars);
  if (!coins || !dollars) return res.status(400).json({ message: 'Valid payment package is required.' });
  const payment = { buyerEmail: req.user.email, coins, dollars, transactionId: `DEMO-${Date.now()}`, date: new Date() };
  await payments.insertOne(payment);
  await users.updateOne({ email: req.user.email }, { $inc: { coin: coins } });
  res.status(201).json(payment);
});

app.get('/payments/mine', requireAuth, requireRole('Buyer'), async (req, res) => {
  const { payments } = getCollections();
  res.json(await payments.find({ buyerEmail: req.user.email }).sort({ date: -1 }).toArray());
});

app.post('/withdrawals', requireAuth, requireRole('Worker'), async (req, res) => {
  const { users, withdrawals } = getCollections();
  const user = await users.findOne({ email: req.user.email });
  const withdrawalCoin = Number(req.body.withdrawalCoin);
  if (user.coin < 200 || withdrawalCoin > user.coin || withdrawalCoin < 200) {
    return res.status(400).json({ message: 'Insufficient coin.' });
  }
  const doc = {
    workerEmail: user.email,
    workerName: user.name,
    withdrawalCoin,
    withdrawalAmount: withdrawalCoin / 20,
    paymentSystem: req.body.paymentSystem,
    accountNumber: req.body.accountNumber,
    withdrawDate: new Date(),
    status: 'pending'
  };
  await withdrawals.insertOne(doc);
  res.status(201).json(doc);
});

app.get('/withdrawals/pending', requireAuth, requireRole('Admin'), async (_req, res) => {
  const { withdrawals } = getCollections();
  res.json(await withdrawals.find({ status: 'pending' }).sort({ withdrawDate: -1 }).toArray());
});

app.patch('/withdrawals/:id/approve', requireAuth, requireRole('Admin'), async (req, res) => {
  const { withdrawals, users, notifications } = getCollections();
  const withdrawal = await withdrawals.findOne({ _id: new ObjectId(req.params.id) });
  if (!withdrawal) return res.status(404).json({ message: 'Withdrawal not found.' });
  await withdrawals.updateOne({ _id: withdrawal._id }, { $set: { status: 'approved' } });
  await users.updateOne({ email: withdrawal.workerEmail }, { $inc: { coin: -withdrawal.withdrawalCoin } });
  await notifications.insertOne({
    message: `Your withdrawal request for $${withdrawal.withdrawalAmount} was approved`,
    toEmail: withdrawal.workerEmail,
    actionRoute: '/dashboard/withdrawals',
    time: new Date()
  });
  res.json({ ok: true });
});

app.get('/notifications', requireAuth, async (req, res) => {
  const { notifications } = getCollections();
  res.json(await notifications.find({ toEmail: req.user.email }).sort({ time: -1 }).limit(20).toArray());
});

app.get('/stats', requireAuth, async (req, res) => {
  const { users, tasks, submissions, payments } = getCollections();
  if (req.user.role === 'Buyer') {
    const buyerTasks = await tasks.find({ buyerEmail: req.user.email }).toArray();
    const paid = await submissions.find({ buyerEmail: req.user.email, status: 'approved' }).toArray();
    return res.json({
      totalTasks: buyerTasks.length,
      pendingTasks: buyerTasks.reduce((sum, task) => sum + Number(task.requiredWorkers || 0), 0),
      totalPaid: paid.reduce((sum, sub) => sum + Number(sub.payableAmount || 0), 0)
    });
  }
  if (req.user.role === 'Worker') {
    const subs = await submissions.find({ workerEmail: req.user.email }).toArray();
    return res.json({
      totalSubmissions: subs.length,
      pendingSubmissions: subs.filter((sub) => sub.status === 'pending').length,
      totalEarning: subs.filter((sub) => sub.status === 'approved').reduce((sum, sub) => sum + Number(sub.payableAmount || 0), 0)
    });
  }
  const [worker, buyer, allUsers, paymentDocs] = await Promise.all([
    users.countDocuments({ role: 'Worker' }),
    users.countDocuments({ role: 'Buyer' }),
    users.find().toArray(),
    payments.find().toArray()
  ]);
  res.json({
    totalWorker: worker,
    totalBuyer: buyer,
    totalCoin: allUsers.reduce((sum, user) => sum + Number(user.coin || 0), 0),
    totalPayments: paymentDocs.reduce((sum, payment) => sum + Number(payment.dollars || 0), 0)
  });
});

connectDb()
  .then(seedAdmin)
  .then(seedDemoData)
  .then(() => app.listen(port, () => console.log(`EarnPilot API running on ${port}`)))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
