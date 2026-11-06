'use strict';

const path = require('node:path');
const { openDatabase } = require('./src/db');
const { createApp } = require('./src/app');

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');

const db = openDatabase(path.join(DATA_DIR, 'paymybill.db'));
const app = createApp({
  db,
  uploadDir: path.join(DATA_DIR, 'uploads'),
  secureCookies: process.env.NODE_ENV === 'production',
});

app.listen(PORT, () => {
  console.log(`PayMyBill in ascolto su http://localhost:${PORT}`);
});
