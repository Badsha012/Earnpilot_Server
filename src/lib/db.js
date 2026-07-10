import { MongoClient, ObjectId, ServerApiVersion } from 'mongodb';

let client;
let db;
let usingMemoryDb = false;

export async function connectDb() {
  if (db) return db;
  if (process.env.MONGODB_MODE === 'memory') {
    return connectMemoryDb('MONGODB_MODE=memory is enabled for local demo.');
  }
  const mongoUri = resolveMongoUri();
  if (!mongoUri) {
    return connectMemoryDb('Add MONGODB_URI or MONGODB_CLUSTER_HOST for persistent data.');
  }
  try {
    client = new MongoClient(mongoUri, {
      serverSelectionTimeoutMS: Number(process.env.MONGODB_TIMEOUT_MS || 8000),
      serverApi: {
        version: ServerApiVersion.v1,
        strict: true,
        deprecationErrors: true
      }
    });
    await client.connect();
    db = client.db();
    await db.collection('users').createIndex({ email: 1 }, { unique: true });
    console.log('EarnPilot API connected to MongoDB Atlas.');
    return db;
  } catch (error) {
    if (process.env.ALLOW_MEMORY_FALLBACK === 'true') {
      return connectMemoryDb(`MongoDB connection failed (${error.code || error.message}). Using in-memory demo database.`);
    }
    throw error;
  }
}

function connectMemoryDb(reason) {
  usingMemoryDb = true;
  db = createMemoryDb();
  console.log(`EarnPilot API using in-memory demo database. ${reason}`);
  return db;
}

export function getCollections() {
  if (!db) throw new Error('Database is not connected yet.');
  return {
    users: db.collection('users'),
    tasks: db.collection('tasks'),
    submissions: db.collection('submissions'),
    payments: db.collection('payments'),
    withdrawals: db.collection('withdrawals'),
    notifications: db.collection('notifications')
  };
}

export function isUsingMemoryDb() {
  return usingMemoryDb;
}

class MemoryQuery {
  constructor(items) {
    this.items = items;
  }

  sort(sortBy = {}) {
    const [[key, direction] = []] = Object.entries(sortBy);
    if (key) {
      this.items = [...this.items].sort((a, b) => {
        const left = normalizeValue(a[key]);
        const right = normalizeValue(b[key]);
        if (left < right) return direction === -1 ? 1 : -1;
        if (left > right) return direction === -1 ? -1 : 1;
        return 0;
      });
    }
    return this;
  }

  limit(count) {
    this.items = this.items.slice(0, count);
    return this;
  }

  skip(count) {
    this.items = this.items.slice(count);
    return this;
  }

  project(projection = {}) {
    this.items = this.items.map((item) => {
      const copy = { ...item };
      Object.entries(projection).forEach(([key, value]) => {
        if (value === 0) delete copy[key];
      });
      return copy;
    });
    return this;
  }

  async toArray() {
    return this.items.map((item) => ({ ...item }));
  }
}

class MemoryCollection {
  constructor(seed = []) {
    this.items = seed;
  }

  async createIndex() {
    return null;
  }

  find(filter = {}) {
    return new MemoryQuery(this.items.filter((item) => matchesFilter(item, filter)));
  }

  async findOne(filter = {}) {
    const item = this.items.find((entry) => matchesFilter(entry, filter));
    return item ? { ...item } : null;
  }

  async insertOne(doc) {
    const item = { ...doc, _id: doc._id || new ObjectId() };
    this.items.push(item);
    return { insertedId: item._id };
  }

  async updateOne(filter, update = {}) {
    const item = this.items.find((entry) => matchesFilter(entry, filter));
    if (!item) return { matchedCount: 0, modifiedCount: 0 };
    Object.entries(update.$set || {}).forEach(([key, value]) => {
      item[key] = value;
    });
    Object.entries(update.$inc || {}).forEach(([key, value]) => {
      item[key] = Number(item[key] || 0) + Number(value);
    });
    return { matchedCount: 1, modifiedCount: 1 };
  }

  async deleteOne(filter) {
    const index = this.items.findIndex((entry) => matchesFilter(entry, filter));
    if (index === -1) return { deletedCount: 0 };
    this.items.splice(index, 1);
    return { deletedCount: 1 };
  }

  async countDocuments(filter = {}) {
    return this.items.filter((item) => matchesFilter(item, filter)).length;
  }
}

function createMemoryDb() {
  const collections = new Map();
  return {
    collection(name) {
      if (!collections.has(name)) collections.set(name, new MemoryCollection());
      return collections.get(name);
    }
  };
}

function matchesFilter(item, filter = {}) {
  return Object.entries(filter).every(([key, expected]) => {
    const actual = item[key];
    if (expected && typeof expected === 'object' && !(expected instanceof ObjectId) && !Array.isArray(expected)) {
      if ('$gt' in expected) return Number(actual) > Number(expected.$gt);
      return Object.entries(expected).every(([nestedKey, nestedValue]) => item[nestedKey] === nestedValue);
    }
    return normalizeValue(actual) === normalizeValue(expected);
  });
}

function normalizeValue(value) {
  if (value instanceof ObjectId) return value.toString();
  if (value instanceof Date) return value.getTime();
  return value;
}

function resolveMongoUri() {
  const directUri = process.env.MONGODB_URI?.trim();
  if (directUri && !directUri.includes('user:password')) return directUri;

  const username = process.env.MONGODB_USERNAME?.trim();
  const password = process.env.MONGODB_PASSWORD?.trim();
  const clusterHost = process.env.MONGODB_CLUSTER_HOST?.trim();
  const database = process.env.MONGODB_DATABASE?.trim() || 'earnpilot';

  if (!username || !password || !clusterHost) return '';

  return `mongodb+srv://${encodeURIComponent(username)}:${encodeURIComponent(password)}@${clusterHost}/${database}?retryWrites=true&w=majority`;
}
