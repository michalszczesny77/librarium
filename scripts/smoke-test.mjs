#!/usr/bin/env node
/**
 * API smoke test for Librarium (no extra dependencies).
 *
 * By default it starts a temporary server on a free port with a temporary
 * DATA_DIR seeded from the neutral demo library, runs the full API check,
 * then stops the server and removes the temporary directory.
 *
 * Usage:
 *   npm run test:api
 *   BASE_URL=http://localhost:3011 npm run test:api
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const EXTERNAL_BASE_URL = process.env.BASE_URL
const SMALL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const SMALL_PDF_BASE64 = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n').toString('base64')

const EXPECTED_SHELVES = ['biznes', 'rozwoj', 'nauka', 'fikcja', 'finanse', 'inne']
const EXPECTED_DEMO_IDS = [
  'bk_ddia',
  'bk_pragprog',
  'bk_deepwork',
  'bk_sapiens',
  'bk_dune',
  'bk_meditations',
]
const VALID_STATES = ['desk', 'nightstand', 'queue_desk', 'queue_night', 'read', 'dnf', 'wishlist']

let baseUrl = EXTERNAL_BASE_URL ? EXTERNAL_BASE_URL.replace(/\/+$/, '') : ''
let tempDir = null
let serverProcess = null
let passed = 0
let failed = 0
const failures = []

function check(name, condition, details = '') {
  if (condition) {
    passed += 1
    console.log(`PASS  ${name}${details ? ` (${details})` : ''}`)
  } else {
    failed += 1
    failures.push(name)
    console.log(`FAIL  ${name}${details ? ` (${details})` : ''}`)
  }
  return Boolean(condition)
}

async function requestJson(pathname, init = {}) {
  const headers = {
    ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    ...(init.headers || {}),
  }
  const res = await fetch(`${baseUrl}${pathname}`, { ...init, headers })
  const text = await res.text()
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = text
  }
  return { res, data, text }
}

function findBook(library, id) {
  return library?.books?.find((b) => b.id === id)
}

function queueBooksOf(library, state) {
  return (library?.books ?? [])
    .filter((b) => b.state === state)
    .sort((a, b) => (a.queuePosition ?? 0) - (b.queuePosition ?? 0))
}

function orderedIdsMatch(library, state, ids) {
  const q = queueBooksOf(library, state)
  return q.length === ids.length && q.every((b, i) => b.id === ids[i] && b.queuePosition === i + 1)
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

async function startServer() {
  if (EXTERNAL_BASE_URL) return
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'librarium-smoke-'))
  const port = await getFreePort()
  baseUrl = `http://127.0.0.1:${port}`
  const tsxCli = path.join(ROOT, 'node_modules', 'tsx', 'dist', 'cli.mjs')
  if (!fs.existsSync(tsxCli)) {
    throw new Error('tsx is missing. Run npm install first.')
  }
  let stderr = ''
  serverProcess = spawn(process.execPath, [tsxCli, 'server/index.ts'], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(port),
      DATA_DIR: tempDir,
      MARKDOWN_EXPORT_DIR: '',
      BRAIN_BOOKS_DIR: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  serverProcess.stderr.on('data', (chunk) => {
    stderr += chunk.toString()
  })
  const deadline = Date.now() + 15000
  while (Date.now() < deadline) {
    if (serverProcess.exitCode !== null) {
      throw new Error(`Test server exited early (${serverProcess.exitCode}): ${stderr}`)
    }
    try {
      const res = await fetch(`${baseUrl}/api/health`)
      if (res.ok) return
    } catch {
      /* wait for server */
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error(`Test server did not become healthy: ${stderr}`)
}

async function stopServer() {
  if (serverProcess) {
    const proc = serverProcess
    serverProcess = null
    if (proc.exitCode === null) {
      proc.kill('SIGTERM')
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          try { proc.kill('SIGKILL') } catch { /* ignore */ }
          resolve()
        }, 3000)
        proc.once('exit', () => {
          clearTimeout(timer)
          resolve()
        })
      })
    }
  }
  if (tempDir) {
    try { fs.rmSync(tempDir, { recursive: true, force: true }) } catch { /* ignore */ }
    tempDir = null
  }
}

function snapshotShape(lib) {
  return {
    books: (lib?.books ?? [])
      .map((b) => ({
        id: b.id,
        title: b.title,
        author: b.author,
        category: b.category,
        state: b.state,
        queuePosition: b.queuePosition ?? null,
        coverUrl: b.coverUrl ?? null,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    shelves: (lib?.shelves ?? []).map((s) => ({ id: s.id, label: s.label })),
  }
}

function listFilesRecursive(dir, base = dir) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listFilesRecursive(full, base))
    else out.push(path.relative(base, full).split(path.sep).join('/'))
  }
  return out.sort()
}

async function main() {
  await startServer()
  console.log(`Librarium API smoke test: ${baseUrl}${tempDir ? ` (DATA_DIR=${tempDir})` : ''}\n`)

  let createdId = null
  let initialShape = null
  const title = `Smoke Test Book ${Date.now()}`

  try {
    // 1. Demo seed and initial library
    const libRes = await requestJson('/api/library')
    const lib = libRes.data
    const libOk = check(
      'GET /api/library returns 200 with books and shelves',
      libRes.res.status === 200 && Array.isArray(lib?.books) && Array.isArray(lib?.shelves),
      `status ${libRes.res.status}, books ${lib?.books?.length ?? '?'}, shelves ${lib?.shelves?.length ?? '?'}`,
    )
    if (!libOk) throw new Error('Could not load the library. Stopping the test.')

    initialShape = snapshotShape(lib)
    check('Demo seed contains 6 books', lib.books.length === 6, `books: ${lib.books.length}`)
    check(
      'Demo seed contains the expected 6 titles',
      EXPECTED_DEMO_IDS.every((id) => lib.books.some((b) => b.id === id)) &&
        lib.books.every((b) => EXPECTED_DEMO_IDS.includes(b.id)),
      lib.books.map((b) => b.id).join(', '),
    )
    check(
      'Default shelves are present in order',
      lib.shelves.length === 6 && EXPECTED_SHELVES.every((id, i) => lib.shelves[i]?.id === id),
      lib.shelves.map((s) => s.id).join(', '),
    )
    check(
      'Books use the v3 model',
      lib.books.every(
        (b) =>
          EXPECTED_SHELVES.includes(b.category) &&
          VALID_STATES.includes(b.state) &&
          typeof b.title === 'string' &&
          typeof b.author === 'string',
      ),
      'category and state valid for every book',
    )
    const states = Object.fromEntries(VALID_STATES.map((s) => [s, 0]))
    for (const b of lib.books) states[b.state] += 1
    check(
      'Demo seed covers reading, queued, finished, and wishlist states',
      states.desk === 1 &&
        states.nightstand === 1 &&
        states.queue_desk === 1 &&
        states.queue_night === 1 &&
        states.read === 1 &&
        states.wishlist === 1,
      JSON.stringify(states),
    )
    check(
      'Demo seed queues are numbered 1..n',
      orderedIdsMatch(lib, 'queue_desk', ['bk_pragprog']) &&
        orderedIdsMatch(lib, 'queue_night', ['bk_meditations']),
      'queue_desk: bk_pragprog, queue_night: bk_meditations',
    )
    check(
      'Demo seed books have local SVG covers',
      lib.books.every((b) => typeof b.coverUrl === 'string' && /^\/covers\/[a-z0-9_-]+\.svg$/.test(b.coverUrl)),
      lib.books.map((b) => b.coverUrl).join(', '),
    )

    // 2. Demo notes
    const ddiaNotes = await requestJson('/api/books/bk_ddia/notes')
    check(
      'Demo note for Designing Data-Intensive Applications is present',
      ddiaNotes.res.status === 200 &&
        typeof ddiaNotes.data?.markdown === 'string' &&
        ddiaNotes.data.markdown.includes('Designing Data-Intensive Applications') &&
        Array.isArray(ddiaNotes.data.attachments) &&
        ddiaNotes.data.attachments.length === 0,
      `status ${ddiaNotes.res.status}`,
    )
    let allDemoNotes = true
    for (const id of EXPECTED_DEMO_IDS) {
      const r = await requestJson(`/api/books/${id}/notes`)
      if (r.res.status !== 200 || !r.data?.markdown?.trim()) allDemoNotes = false
    }
    check('Every demo book has a starter note', allDemoNotes, '6 books checked')
    const missingNotes = await requestJson('/api/books/bk_missing/notes')
    check('Notes for an unknown book return 404', missingNotes.res.status === 404, `status ${missingNotes.res.status}`)

    // 3. Book validation and creation
    const createInvalidTitle = await requestJson('/api/books', {
      method: 'POST',
      body: JSON.stringify({ title: '   ', author: 'Test Author' }),
    })
    check('POST /api/books rejects a missing title', createInvalidTitle.res.status === 400, `status ${createInvalidTitle.res.status}`)
    const createInvalidAuthor = await requestJson('/api/books', {
      method: 'POST',
      body: JSON.stringify({ title: 'Valid Title', author: '' }),
    })
    check('POST /api/books rejects a missing author', createInvalidAuthor.res.status === 400, `status ${createInvalidAuthor.res.status}`)
    const createInvalidState = await requestJson('/api/books', {
      method: 'POST',
      body: JSON.stringify({ title: 'Valid Title', author: 'Test Author', state: 'invalid' }),
    })
    check('POST /api/books rejects an invalid state', createInvalidState.res.status === 400, `status ${createInvalidState.res.status}`)
    const createInvalidCategory = await requestJson('/api/books', {
      method: 'POST',
      body: JSON.stringify({ title: 'Valid Title', author: 'Test Author', category: 'missing' }),
    })
    check('POST /api/books rejects an unknown category', createInvalidCategory.res.status === 400, `status ${createInvalidCategory.res.status}`)

    const createDeskConflict = await requestJson('/api/books', {
      method: 'POST',
      body: JSON.stringify({ title: 'Desk Conflict', author: 'Test Author', category: 'rozwoj', state: 'desk' }),
    })
    check(
      'POST /api/books returns 409 when the desk slot is taken',
      createDeskConflict.res.status === 409 &&
        createDeskConflict.data?.code === 'SLOT_TAKEN' &&
        createDeskConflict.data?.holder?.id === 'bk_ddia',
      `status ${createDeskConflict.res.status}`,
    )
    const createNightConflict = await requestJson('/api/books', {
      method: 'POST',
      body: JSON.stringify({ title: 'Night Conflict', author: 'Test Author', category: 'rozwoj', state: 'nightstand' }),
    })
    check(
      'POST /api/books returns 409 when the nightstand slot is taken',
      createNightConflict.res.status === 409 &&
        createNightConflict.data?.code === 'SLOT_TAKEN' &&
        createNightConflict.data?.holder?.id === 'bk_dune',
      `status ${createNightConflict.res.status}`,
    )

    const createRes = await requestJson('/api/books', {
      method: 'POST',
      body: JSON.stringify({
        title,
        author: 'Test Author',
        category: 'rozwoj',
        state: 'queue_desk',
        description: 'Created by the API smoke test.',
      }),
    })
    const created = createRes.data?.books?.find((b) => b.title === title)
    createdId = created?.id ?? null
    check(
      'POST /api/books creates a book and appends it to the desk queue',
      createRes.res.status === 201 &&
        typeof createdId === 'string' &&
        created?.queuePosition === 2 &&
        created?.category === 'rozwoj' &&
        created?.state === 'queue_desk',
      `status ${createRes.res.status}, id ${createdId}`,
    )
    if (!createdId) throw new Error('Could not create the test book. Stopping the test.')

    // 4. Patch and queues
    const patchTitle = await requestJson(`/api/books/${createdId}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: `${title} edited`, author: 'Edited Author', description: 'Updated description.' }),
    })
    check(
      'PATCH /api/books/:id updates editable fields',
      patchTitle.res.status === 200 &&
        findBook(patchTitle.data, createdId)?.title === `${title} edited` &&
        findBook(patchTitle.data, createdId)?.author === 'Edited Author' &&
        findBook(patchTitle.data, createdId)?.description === 'Updated description.',
      `status ${patchTitle.res.status}`,
    )
    const patchDeskConflict = await requestJson(`/api/books/${createdId}`, {
      method: 'PATCH',
      body: JSON.stringify({ state: 'desk' }),
    })
    check('PATCH /api/books/:id rejects a taken desk slot', patchDeskConflict.res.status === 409, `status ${patchDeskConflict.res.status}`)
    const patchNightConflict = await requestJson(`/api/books/${createdId}`, {
      method: 'PATCH',
      body: JSON.stringify({ state: 'nightstand' }),
    })
    check('PATCH /api/books/:id rejects a taken nightstand slot', patchNightConflict.res.status === 409, `status ${patchNightConflict.res.status}`)
    const patchToWishlist = await requestJson(`/api/books/${createdId}`, {
      method: 'PATCH',
      body: JSON.stringify({ state: 'wishlist' }),
    })
    check('PATCH /api/books/:id rejects moving a library book to wishlist', patchToWishlist.res.status === 400, `status ${patchToWishlist.res.status}`)
    const patchToRead = await requestJson(`/api/books/${createdId}`, {
      method: 'PATCH',
      body: JSON.stringify({ state: 'read' }),
    })
    check(
      'PATCH /api/books/:id changes state to read and clears queuePosition',
      patchToRead.res.status === 200 &&
        findBook(patchToRead.data, createdId)?.state === 'read' &&
        findBook(patchToRead.data, createdId)?.queuePosition === undefined,
      `status ${patchToRead.res.status}`,
    )
    const patchBackToQueue = await requestJson(`/api/books/${createdId}`, {
      method: 'PATCH',
      body: JSON.stringify({ state: 'queue_desk' }),
    })
    check(
      'PATCH /api/books/:id moves the book back to the end of the queue',
      patchBackToQueue.res.status === 200 && findBook(patchBackToQueue.data, createdId)?.queuePosition === 2,
      `status ${patchBackToQueue.res.status}`,
    )
    const reorderRes = await requestJson('/api/books/reorder', {
      method: 'POST',
      body: JSON.stringify({ state: 'queue_desk', orderedIds: [createdId, 'bk_pragprog'] }),
    })
    check(
      'POST /api/books/reorder changes queue order and renumbers positions',
      reorderRes.res.status === 200 &&
        orderedIdsMatch(reorderRes.data, 'queue_desk', [createdId, 'bk_pragprog']),
      `status ${reorderRes.res.status}`,
    )
    const reorderRestore = await requestJson('/api/books/reorder', {
      method: 'POST',
      body: JSON.stringify({ state: 'queue_desk', orderedIds: ['bk_pragprog', createdId] }),
    })
    check(
      'POST /api/books/reorder restores queue order',
      reorderRestore.res.status === 200 &&
        orderedIdsMatch(reorderRestore.data, 'queue_desk', ['bk_pragprog', createdId]),
      `status ${reorderRestore.res.status}`,
    )
    const reorderBad = await requestJson('/api/books/reorder', {
      method: 'POST',
      body: JSON.stringify({ state: 'queue_desk', orderedIds: [createdId, createdId] }),
    })
    check('POST /api/books/reorder rejects duplicate ids', reorderBad.res.status === 400, `status ${reorderBad.res.status}`)
    const reorderUnknown = await requestJson('/api/books/reorder', {
      method: 'POST',
      body: JSON.stringify({ state: 'queue_desk', orderedIds: ['bk_does_not_exist'] }),
    })
    check('POST /api/books/reorder rejects unknown ids', reorderUnknown.res.status === 400, `status ${reorderUnknown.res.status}`)

    // 5. Notes and attachments
    const putNotes = await requestJson(`/api/books/${createdId}/notes`, {
      method: 'PUT',
      body: JSON.stringify({ markdown: 'Smoke test note line 1\nLine 2' }),
    })
    const getNotes = await requestJson(`/api/books/${createdId}/notes`)
    check(
      'PUT and GET /api/books/:id/notes persist plain text notes',
      putNotes.res.status === 200 &&
        getNotes.res.status === 200 &&
        getNotes.data?.markdown === 'Smoke test note line 1\nLine 2',
      `status ${getNotes.res.status}`,
    )
    const uploadPng = await requestJson(`/api/books/${createdId}/notes/attachments`, {
      method: 'POST',
      body: JSON.stringify({ dataUrl: `data:image/png;base64,${SMALL_PNG_BASE64}`, name: 'Sample.png' }),
    })
    const pngAttachment = uploadPng.data?.attachment
    check(
      'POST notes attachment accepts a valid PNG and returns a URL',
      uploadPng.res.status === 201 &&
        pngAttachment?.kind === 'image' &&
        typeof pngAttachment?.url === 'string' &&
        uploadPng.data?.attachments?.length === 1,
      `status ${uploadPng.res.status}`,
    )
    const uploadPdf = await requestJson(`/api/books/${createdId}/notes/attachments`, {
      method: 'POST',
      body: JSON.stringify({ dataUrl: `data:application/pdf;base64,${SMALL_PDF_BASE64}`, name: 'Notes.pdf' }),
    })
    const pdfAttachment = uploadPdf.data?.attachment
    check(
      'POST notes attachment accepts a valid PDF',
      uploadPdf.res.status === 201 && pdfAttachment?.kind === 'pdf' && uploadPdf.data?.attachments?.length === 2,
      `status ${uploadPdf.res.status}`,
    )
    if (pngAttachment?.url) {
      const fetchAttachment = await fetch(`${baseUrl}${pngAttachment.url}`)
      check(
        'GET note attachment returns image/png',
        fetchAttachment.status === 200 && (fetchAttachment.headers.get('content-type') || '').includes('image/png'),
        `status ${fetchAttachment.status}`,
      )
    }
    const badAttachment = await requestJson(`/api/books/${createdId}/notes/attachments`, {
      method: 'POST',
      body: JSON.stringify({ dataUrl: 'data:image/png;base64,QUJDREVGRw==', name: 'Bad.png' }),
    })
    check('POST notes attachment rejects invalid image bytes', badAttachment.res.status === 400, `status ${badAttachment.res.status}`)
    const traversalAttachment = await fetch(`${baseUrl}/api/note-attachments/${createdId}/..%2F..%2Fpackage.json`)
    check(
      'GET note attachment rejects path traversal',
      traversalAttachment.status === 400 || traversalAttachment.status === 404,
      `status ${traversalAttachment.status}`,
    )
    for (const attachment of [pngAttachment, pdfAttachment]) {
      if (!attachment?.id) continue
      const delAttachment = await requestJson(`/api/books/${createdId}/notes/attachments/${attachment.id}`, { method: 'DELETE' })
      check(
        `DELETE attachment ${attachment.kind} removes it`,
        delAttachment.res.status === 200 && Array.isArray(delAttachment.data?.attachments),
        `status ${delAttachment.res.status}`,
      )
    }

    // 6. Covers
    const uploadCover = await requestJson(`/api/books/${createdId}/cover`, {
      method: 'POST',
      body: JSON.stringify({ dataUrl: `data:image/png;base64,${SMALL_PNG_BASE64}` }),
    })
    const coverUrl = findBook(uploadCover.data, createdId)?.coverUrl
    check(
      'POST /api/books/:id/cover uploads a PNG cover',
      uploadCover.res.status === 200 && typeof coverUrl === 'string' && /^\/api\/covers\/[A-Za-z0-9._-]+\.png$/.test(coverUrl),
      `status ${uploadCover.res.status}, coverUrl ${coverUrl}`,
    )
    if (coverUrl) {
      const fetchCover = await fetch(`${baseUrl}${coverUrl}`)
      check(
        'GET uploaded cover returns image/png',
        fetchCover.status === 200 && (fetchCover.headers.get('content-type') || '').includes('image/png'),
        `status ${fetchCover.status}`,
      )
    }
    const badCover = await requestJson(`/api/books/${createdId}/cover`, {
      method: 'POST',
      body: JSON.stringify({ dataUrl: 'data:image/png;base64,QUJDREVGRw==' }),
    })
    check('POST cover rejects invalid image bytes', badCover.res.status === 400, `status ${badCover.res.status}`)
    const coverTraversal = await fetch(`${baseUrl}/api/covers/..%2F..%2Fpackage.json`)
    check(
      'GET /api/covers rejects path traversal',
      coverTraversal.status === 400 || coverTraversal.status === 404,
      `status ${coverTraversal.status}`,
    )
    const deleteCover = await requestJson(`/api/books/${createdId}/cover`, { method: 'DELETE' })
    check(
      'DELETE cover restores the previous cover value',
      deleteCover.res.status === 200 && findBook(deleteCover.data, createdId)?.coverUrl === undefined,
      `status ${deleteCover.res.status}`,
    )

    // 7. Shelves
    const createShelf = await requestJson('/api/shelves', {
      method: 'POST',
      body: JSON.stringify({ label: 'Essays', description: 'Long-form essays.' }),
    })
    check(
      'POST /api/shelves creates a new shelf',
      createShelf.res.status === 201 &&
        createShelf.data?.shelves?.some((s) => s.id === 'essays' && s.label === 'Essays') &&
        createShelf.data.shelves.length === 7,
      `status ${createShelf.res.status}`,
    )
    const duplicateShelf = await requestJson('/api/shelves', {
      method: 'POST',
      body: JSON.stringify({ label: 'Essays' }),
    })
    check('POST /api/shelves rejects a duplicate name', duplicateShelf.res.status === 409, `status ${duplicateShelf.res.status}`)
    const renameShelf = await requestJson('/api/shelves/essays', {
      method: 'PATCH',
      body: JSON.stringify({ label: 'Essays and Ideas', description: 'Updated.' }),
    })
    check(
      'PATCH /api/shelves/:id renames a shelf',
      renameShelf.res.status === 200 &&
        renameShelf.data?.shelves?.some((s) => s.id === 'essays' && s.label === 'Essays and Ideas'),
      `status ${renameShelf.res.status}`,
    )
    const emptyShelf = await requestJson('/api/shelves/essays', {
      method: 'PATCH',
      body: JSON.stringify({ label: '   ' }),
    })
    check('PATCH /api/shelves/:id rejects an empty label', emptyShelf.res.status === 400, `status ${emptyShelf.res.status}`)
    const moveToShelf = await requestJson(`/api/books/${createdId}`, {
      method: 'PATCH',
      body: JSON.stringify({ category: 'essays' }),
    })
    check(
      'PATCH /api/books/:id moves a book to a custom shelf',
      moveToShelf.res.status === 200 && findBook(moveToShelf.data, createdId)?.category === 'essays',
      `status ${moveToShelf.res.status}`,
    )
    const reorderShelf = await requestJson('/api/books/reorder', {
      method: 'POST',
      body: JSON.stringify({ shelf: 'essays', orderedIds: [createdId] }),
    })
    check(
      'POST /api/books/reorder stores shelf order',
      reorderShelf.res.status === 200 && reorderShelf.data?.shelfOrder?.essays?.[0] === createdId,
      `status ${reorderShelf.res.status}`,
    )
    const deleteShelf = await requestJson('/api/shelves/essays', { method: 'DELETE' })
    check(
      'DELETE /api/shelves/:id moves its books to unassigned',
      deleteShelf.res.status === 200 &&
        findBook(deleteShelf.data, createdId)?.category === 'unassigned' &&
        deleteShelf.data?.shelves?.length === 6 &&
        !('essays' in (deleteShelf.data?.shelfOrder ?? {})),
      `status ${deleteShelf.res.status}`,
    )
    const restoreCategory = await requestJson(`/api/books/${createdId}`, {
      method: 'PATCH',
      body: JSON.stringify({ category: 'rozwoj' }),
    })
    check(
      'PATCH /api/books/:id restores the category after shelf deletion',
      restoreCategory.res.status === 200 && findBook(restoreCategory.data, createdId)?.category === 'rozwoj',
      `status ${restoreCategory.res.status}`,
    )

    // 8. Archive, restore, purge
    const archiveRes = await requestJson(`/api/books/${createdId}`, { method: 'DELETE' })
    check(
      'DELETE /api/books/:id archives the book without deleting notes',
      archiveRes.res.status === 200 &&
        !findBook(archiveRes.data, createdId) &&
        archiveRes.data?.archive?.some((entry) => entry.book?.id === createdId),
      `status ${archiveRes.res.status}`,
    )
    const archivedNoteFile = tempDir ? path.join(tempDir, 'notes', `${createdId}.md`) : null
    check(
      'Archived books keep their notes file until permanent deletion',
      archivedNoteFile
        ? fs.existsSync(archivedNoteFile) &&
            fs.readFileSync(archivedNoteFile, 'utf-8') === 'Smoke test note line 1\nLine 2'
        : true,
      archivedNoteFile ? 'notes file retained on disk' : 'external server mode',
    )
    const restoreRes = await requestJson(`/api/books/${createdId}/restore`, { method: 'POST' })
    check(
      'POST /api/books/:id/restore restores the archived book',
      restoreRes.res.status === 200 &&
        findBook(restoreRes.data, createdId)?.title === `${title} edited` &&
        !(restoreRes.data?.archive ?? []).some((entry) => entry.book?.id === createdId),
      `status ${restoreRes.res.status}`,
    )
    const restoredNotes = await requestJson(`/api/books/${createdId}/notes`)
    check(
      'Restored book keeps its notes',
      restoredNotes.res.status === 200 &&
        restoredNotes.data?.markdown === 'Smoke test note line 1\nLine 2',
      `status ${restoredNotes.res.status}`,
    )
    const archiveAgain = await requestJson(`/api/books/${createdId}`, { method: 'DELETE' })
    const purgeRes = await requestJson(`/api/archive/${createdId}`, { method: 'DELETE' })
    check(
      'DELETE /api/archive/:id permanently removes the archived book',
      archiveAgain.res.status === 200 &&
        purgeRes.res.status === 200 &&
        !findBook(purgeRes.data, createdId) &&
        !(purgeRes.data?.archive ?? []).some((entry) => entry.book?.id === createdId),
      `status ${purgeRes.res.status}`,
    )
    const notesAfterPurge = await requestJson(`/api/books/${createdId}/notes`)
    check('Permanent deletion removes the notes file', notesAfterPurge.res.status === 404, `status ${notesAfterPurge.res.status}`)
    const purgeMissing = await requestJson(`/api/archive/${createdId}`, { method: 'DELETE' })
    check('DELETE /api/archive/:id returns 404 for a missing archive entry', purgeMissing.res.status === 404, `status ${purgeMissing.res.status}`)
    const deleteMissing = await requestJson('/api/books/bk_missing', { method: 'DELETE' })
    check('DELETE /api/books/:id returns 404 for an unknown book', deleteMissing.res.status === 404, `status ${deleteMissing.res.status}`)

    // 9. Lookup validation (no external network requests)
    for (const badUrl of ['not a url', 'http://localhost:3018/book', 'http://192.168.1.15/book', 'file:///etc/passwd']) {
      const r = await requestJson('/api/books/lookup', { method: 'POST', body: JSON.stringify({ url: badUrl }) })
      check(
        `POST /api/books/lookup rejects ${badUrl.slice(0, 24)}`,
        r.res.status === 400 && r.data?.error === 'Enter a valid book page URL.',
        `status ${r.res.status}`,
      )
    }
    const lookupEmptyTitle = await requestJson('/api/books/lookup', { method: 'POST', body: JSON.stringify({ title: '' }) })
    check('POST /api/books/lookup rejects an empty title', lookupEmptyTitle.res.status === 400, `status ${lookupEmptyTitle.res.status}`)

    // 10. Optional Markdown export is disabled by default
    const exportDisabled = await requestJson('/api/export/markdown', { method: 'POST', body: JSON.stringify({}) })
    check(
      'POST /api/export/markdown returns 503 when MARKDOWN_EXPORT_DIR is not set',
      exportDisabled.res.status === 503 && exportDisabled.data?.code === 'MARKDOWN_EXPORT_NOT_CONFIGURED',
      `status ${exportDisabled.res.status}, code ${exportDisabled.data?.code}`,
    )

    // 11. Final state matches the initial demo library
    const finalLibRes = await requestJson('/api/library')
    const finalShape = snapshotShape(finalLibRes.data)
    check(
      'Final library matches the initial demo seed',
      finalLibRes.res.status === 200 &&
        JSON.stringify(finalShape) === JSON.stringify(initialShape) &&
        !(finalLibRes.data?.archive?.length > 0),
      `books: ${finalLibRes.data?.books?.length}`,
    )

    if (tempDir) {
      const coverFiles = listFilesRecursive(path.join(tempDir, 'covers'))
      const attachmentFiles = listFilesRecursive(path.join(tempDir, 'note-attachments'))
      const imageFiles = listFilesRecursive(path.join(tempDir, 'note-images'))
      const coverHistory = JSON.parse(fs.readFileSync(path.join(tempDir, 'cover-history.json'), 'utf-8'))
      check(
        'Temporary data dir has no leftover files for the deleted test book',
        !coverFiles.some((f) => f.includes(createdId)) &&
          !attachmentFiles.some((f) => f.includes(createdId)) &&
          !imageFiles.some((f) => f.includes(createdId)) &&
          !(createdId in coverHistory),
        `covers: ${coverFiles.length}, attachments: ${attachmentFiles.length}`,
      )
      const demoNotes = fs.readdirSync(path.join(tempDir, 'notes')).sort()
      check(
        'Demo notes are intact on disk',
        demoNotes.length === 6 && demoNotes.every((f) => EXPECTED_DEMO_IDS.map((id) => `${id}.md`).includes(f)),
        `${demoNotes.length} note files`,
      )
    }
  } catch (err) {
    check('Smoke test runs without an exception', false, err instanceof Error ? err.message : String(err))
  } finally {
    if (createdId && EXTERNAL_BASE_URL) {
      try {
        await fetch(`${baseUrl}/api/books/${createdId}`, { method: 'DELETE' })
        await fetch(`${baseUrl}/api/archive/${createdId}`, { method: 'DELETE' })
      } catch {
        /* ignore cleanup errors in external mode */
      }
    }
    await stopServer()
  }

  console.log(`\nResult: ${passed} PASS, ${failed} FAIL`)
  if (failed > 0) {
    console.log(`Failed checks:\n${failures.map((f) => ` - ${f}`).join('\n')}`)
    process.exitCode = 1
  }
}

main().catch(async (err) => {
  console.error('Smoke test crashed:', err)
  await stopServer()
  process.exitCode = 1
})
