const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const sqlite3 = require('sqlite3').verbose();

const app = express();

// ==================== DATABASE SETUP ====================
const dbPath = path.join(__dirname, 'polling.db');
const db = new sqlite3.Database(dbPath);

// Create tables
db.serialize(() => {
  db.run(`
    CREATE TABLE IF NOT EXISTS polls (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      description TEXT,
      options TEXT NOT NULL,
      createdAt DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS fileMetadata (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      filename TEXT NOT NULL,
      originalName TEXT NOT NULL,
      mimeType TEXT,
      size INTEGER,
      uploadedAt DATETIME DEFAULT CURRENT_TIMESTAMP,
      pollId INTEGER,
      FOREIGN KEY(pollId) REFERENCES polls(id)
    )
  `);
});

// ==================== MIDDLEWARE ====================
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Configure multer for file uploads
const uploadsDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadsDir)) {
  fs.mkdirSync(uploadsDir, { recursive: true });
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, uploadsDir);
  },
  filename: (req, file, cb) => {
    const uniqueName = `${Date.now()}-${Math.random().toString(36).substr(2, 9)}${path.extname(file.originalname)}`;
    cb(null, uniqueName);
  }
});

const upload = multer({
  storage,
  limits: { fileSize: 10 * 1024 * 1024 } // 10MB
});

app.use('/uploads', express.static(uploadsDir));

// ==================== API ROUTES ====================

// Create poll
app.post('/api/polls/create', (req, res) => {
  const { title, description, options } = req.body;

  if (!title || !options || options.length < 2) {
    return res.status(400).json({ success: false, message: 'Title and at least 2 options required' });
  }

  const optionsJson = JSON.stringify(options.map((opt, idx) => ({
    id: idx,
    text: opt,
    votes: 0
  })));

  db.run(
    `INSERT INTO polls (title, description, options) VALUES (?, ?, ?)`,
    [title, description || '', optionsJson],
    function(err) {
      if (err) {
        return res.status(500).json({ success: false, message: err.message });
      }
      res.json({ success: true, pollId: this.lastID, message: 'Poll created' });
    }
  );
});

// Get all polls
app.get('/api/polls/all', (req, res) => {
  db.all(`SELECT * FROM polls ORDER BY createdAt DESC`, (err, polls) => {
    if (err) {
      return res.status(500).json({ success: false, message: err.message });
    }

    const formattedPolls = polls.map(poll => ({
      ...poll,
      options: JSON.parse(poll.options)
    }));

    res.json({ success: true, polls: formattedPolls });
  });
});

// Get single poll
app.get('/api/polls/:pollId', (req, res) => {
  const { pollId } = req.params;

  db.get(`SELECT * FROM polls WHERE id = ?`, [pollId], (err, poll) => {
    if (err || !poll) {
      return res.status(404).json({ success: false, message: 'Poll not found' });
    }

    poll.options = JSON.parse(poll.options);
    res.json({ success: true, poll });
  });
});

// Vote on poll
app.post('/api/polls/:pollId/vote', (req, res) => {
  const { pollId } = req.params;
  const { optionId } = req.body;

  db.get(`SELECT * FROM polls WHERE id = ?`, [pollId], (err, poll) => {
    if (err || !poll) {
      return res.status(404).json({ success: false, message: 'Poll not found' });
    }

    const options = JSON.parse(poll.options);
    const option = options.find(opt => opt.id === parseInt(optionId));

    if (!option) {
      return res.status(400).json({ success: false, message: 'Invalid option' });
    }

    option.votes += 1;

    db.run(
      `UPDATE polls SET options = ? WHERE id = ?`,
      [JSON.stringify(options), pollId],
      (err) => {
        if (err) {
          return res.status(500).json({ success: false, message: err.message });
        }
        res.json({ success: true, message: 'Vote recorded' });
      }
    );
  });
});

// Delete poll
app.delete('/api/polls/:pollId', (req, res) => {
  const { pollId } = req.params;

  db.run(`DELETE FROM polls WHERE id = ?`, [pollId], function(err) {
    if (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
    res.json({ success: true, message: 'Poll deleted' });
  });
});

// Upload file
app.post('/api/files/upload', upload.single('file'), (req, res) => {
  if (!req.file) {
    return res.status(400).json({ success: false, message: 'No file uploaded' });
  }

  const { pollId } = req.body;

  db.run(
    `INSERT INTO fileMetadata (filename, originalName, mimeType, size, pollId) VALUES (?, ?, ?, ?, ?)`,
    [req.file.filename, req.file.originalname, req.file.mimetype, req.file.size, pollId || null],
    function(err) {
      if (err) {
        return res.status(500).json({ success: false, message: err.message });
      }
      res.json({
        success: true,
        file: {
          id: this.lastID,
          filename: req.file.filename,
          originalName: req.file.originalname,
          size: req.file.size,
          url: `/uploads/${req.file.filename}`
        }
      });
    }
  );
});

// Get files for poll
app.get('/api/files/poll/:pollId', (req, res) => {
  const { pollId } = req.params;

  db.all(`SELECT * FROM fileMetadata WHERE pollId = ?`, [pollId], (err, files) => {
    if (err) {
      return res.status(500).json({ success: false, message: err.message });
    }
    res.json({ success: true, files: files || [] });
  });
});

// Delete file
app.delete('/api/files/:fileId', (req, res) => {
  const { fileId } = req.params;

  db.get(`SELECT * FROM fileMetadata WHERE id = ?`, [fileId], (err, file) => {
    if (err || !file) {
      return res.status(404).json({ success: false, message: 'File not found' });
    }

    const filePath = path.join(uploadsDir, file.filename);
    fs.unlink(filePath, (unlinkErr) => {
      if (unlinkErr) console.error('File deletion error:', unlinkErr);

      db.run(`DELETE FROM fileMetadata WHERE id = ?`, [fileId], (delErr) => {
        if (delErr) {
          return res.status(500).json({ success: false, message: delErr.message });
        }
        res.json({ success: true, message: 'File deleted' });
      });
    });
  });
});

// ==================== HTML FRONTEND ====================
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'pollingapp.html'));
});

// ==================== SERVER START ====================
const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Server started`);
  console.log(`✅ Polling System running on http://localhost:${PORT}`);
  console.log(`📊 Database: polling.db`);
  console.log(`📁 Uploads: ./uploads`);
});