import { DatabaseSync } from 'node:sqlite';

const META = process.env.EI_CALIBRE_META || '<data-dir>/library/metadata.db';
const APP = process.env.EI_CALIBRE_APP || '<data-dir>/app.db';

const cleanTitle = (value) =>
  String(value || '').replace(/\s*\([^)]*(?:z-library|1lib|z-lib)[^)]*\)/gi, '').replace(/\s+/g, ' ').trim();

function withReadOnly(file, task) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=150');
    return task(db);
  } finally {
    db.close();
  }
}

export function readRecentBooks(username, limit = 6) {
  const n = Math.min(Math.max(Math.trunc(Number(limit)) || 6, 1), 20);
  if (typeof username !== 'string' || !username) return { state: 'unlinked', items: [] };

  const reading = withReadOnly(APP, (app) => {
    const user = app.prepare(
      'SELECT id, allowed_tags, denied_tags, allowed_column_value, denied_column_value FROM user WHERE name COLLATE BINARY = ?',
    ).get(username);
    if (!user) return { state: 'unlinked', items: [] };

    // Let Calibre-Web enforce its full access rules for restricted libraries.
    if ([user.allowed_tags, user.denied_tags, user.allowed_column_value, user.denied_column_value].some(value => String(value || '').trim())) {
      return { state: 'restricted', items: [] };
    }

    const items = app.prepare(`
      WITH state AS (
        SELECT book_id, read_status, last_modified,
               ROW_NUMBER() OVER (PARTITION BY book_id ORDER BY last_modified DESC, id DESC) AS rank
          FROM book_read_link
         WHERE user_id = ?
      ), bookmarks AS (
        SELECT book_id, MAX(id) AS bookmark_id
          FROM bookmark
         WHERE user_id = ? AND format = 'EPUB' COLLATE NOCASE AND length(bookmark_key) > 0
         GROUP BY book_id
      ), relevant AS (
        SELECT book_id FROM state WHERE rank = 1 AND read_status IN (1, 2)
        UNION SELECT book_id FROM bookmarks
      )
      SELECT relevant.book_id, state.read_status, state.last_modified, bookmarks.bookmark_id
        FROM relevant
        LEFT JOIN state ON state.book_id = relevant.book_id AND state.rank = 1
        LEFT JOIN bookmarks ON bookmarks.book_id = relevant.book_id
       ORDER BY state.last_modified DESC, bookmarks.bookmark_id DESC, relevant.book_id
       LIMIT ?
    `).all(user.id, user.id, 40);
    return { state: 'ready', items };
  });

  if (!reading.items.length) return reading;
  return withReadOnly(META, (meta) => {
    const bookById = meta.prepare(`
      SELECT b.id, b.title,
             COALESCE((SELECT group_concat(a.name, ', ') FROM authors a
               JOIN books_authors_link l ON l.author = a.id WHERE l.book = b.id), b.author_sort, '') AS authors,
             EXISTS(SELECT 1 FROM data f WHERE f.book = b.id AND f.format = 'EPUB' COLLATE NOCASE) AS epub
        FROM books b WHERE b.id = ?
    `);
    const items = [];
    for (const row of reading.items) {
      const book = bookById.get(row.book_id);
      if (!book) continue;
      const id = Number(book.id);
      const resume = Boolean(book.epub && row.bookmark_id);
      items.push({
        id, title: cleanTitle(book.title) || '未命名书籍', author: String(book.authors || ''),
        readStatus: Number(row.read_status) || 0,
        statusUpdatedAt: row.last_modified ? String(row.last_modified) : null,
        resume,
        url: resume ? `/calibre/read/${id}/epub` : `/calibre/book/${id}`,
      });
      if (items.length === n) break;
    }
    return { state: 'ready', items };
  });
}
