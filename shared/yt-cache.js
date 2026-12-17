/**
 * IndexedDB-backed local "Black Box" store for YouTube video metadata (v0.4.0).
 *
 * Database: `ExportTabsYouTubeCache` (v2)
 * - Store `videos` (keyPath: `videoId`):
 *     { videoId, title, url, published, channel, views, description, complete, capturedAt, exportedAt }
 * - Store `handles` (keyPath: `key`):
 *     Persists FileSystemDirectoryHandle for Obsidian vault / Por-Ordenar folder.
 *
 * Deduplication: `saveCapturedIfNew(entry)` stores each video once per `videoId`
 * (updates only if an existing entry was an incomplete v0.2.17 date-only migration).
 */
(function (root) {
  'use strict'

  const DB_NAME = 'ExportTabsYouTubeCache'
  const DB_VERSION = 2
  const STORE_VIDEOS = 'videos'
  const STORE_HANDLES = 'handles'
  const LEGACY_STORAGE_KEY = 'ytPublishDateCache'

  let dbPromise = null

  function openDb () {
    if (dbPromise) return dbPromise
    if (typeof indexedDB === 'undefined') {
      return Promise.resolve(null)
    }
    dbPromise = new Promise(function (resolve) {
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION)
        req.onupgradeneeded = function (event) {
          const db = event.target.result
          if (!db.objectStoreNames.contains(STORE_VIDEOS)) {
            db.createObjectStore(STORE_VIDEOS, { keyPath: 'videoId' })
          }
          if (!db.objectStoreNames.contains(STORE_HANDLES)) {
            db.createObjectStore(STORE_HANDLES, { keyPath: 'key' })
          }
        }
        req.onsuccess = function () { resolve(req.result) }
        req.onerror = function () { resolve(null) }
      } catch (_) {
        resolve(null)
      }
    })
    return dbPromise
  }

  async function getVideo (videoId) {
    if (!videoId) return null
    const db = await openDb()
    if (!db) return null
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(STORE_VIDEOS, 'readonly')
        const req = tx.objectStore(STORE_VIDEOS).get(videoId)
        req.onsuccess = function () { resolve(req.result || null) }
        req.onerror = function () { resolve(null) }
      } catch (_) {
        resolve(null)
      }
    })
  }

  async function readAllFromIdb () {
    const db = await openDb()
    if (!db) return {}
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(STORE_VIDEOS, 'readonly')
        const req = tx.objectStore(STORE_VIDEOS).getAll()
        req.onsuccess = function () {
          const map = {}
          const rows = req.result || []
          for (const row of rows) {
            if (row && row.videoId) {
              map[row.videoId] = row
            }
          }
          resolve(map)
        }
        req.onerror = function () { resolve({}) }
      } catch (_) {
        resolve({})
      }
    })
  }

  async function putMany (entriesMap) {
    const keys = Object.keys(entriesMap || {})
    if (keys.length === 0) return true
    const db = await openDb()
    if (!db) return false
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(STORE_VIDEOS, 'readwrite')
        const store = tx.objectStore(STORE_VIDEOS)
        for (const videoId of keys) {
          const record = Object.assign({ videoId: videoId }, entriesMap[videoId])
          store.put(record)
        }
        tx.oncomplete = function () { resolve(true) }
        tx.onerror = function () { resolve(false) }
        tx.onabort = function () { resolve(false) }
      } catch (_) {
        resolve(false)
      }
    })
  }

  /**
   * Deduplicated black-box capture:
   * - If `videoId` already exists and satisfies `isBlackboxReady` (full title + channel + views/desc),
   *   skip (saved once per video).
   * - If an existing record is partial (legacy v0.2.17 date-only or v0.3.0 without title),
   *   enrich it with the newly captured fields while preserving any prior `exportedAt`.
   * @param {Object} entry
   * @returns {Promise<{ saved: boolean, reason: string }>}
   */
  async function saveCapturedIfNew (entry) {
    if (!entry || !entry.videoId) {
      return { saved: false, reason: 'invalid' }
    }
    const existing = await getVideo(entry.videoId)
    const isReady = root.ExportUtils && root.ExportUtils.isBlackboxReady
    if (existing && (isReady ? isReady(existing) : (existing.complete && existing.title))) {
      return { saved: false, reason: 'duplicate' }
    }

    const cleanTitle = typeof entry.title === 'string' ? entry.title.trim() : ''
    const existingTitle = existing && typeof existing.title === 'string' ? existing.title.trim() : ''
    const finalTitle = cleanTitle || existingTitle
    const finalChannel = entry.channel || (existing && existing.channel) || null
    const finalViews = entry.views !== undefined && entry.views !== null && entry.views !== ''
      ? String(entry.views)
      : ((existing && existing.views) || null)
    const finalDesc = typeof entry.description === 'string'
      ? entry.description
      : ((existing && typeof existing.description === 'string') ? existing.description : null)

    const hasChannel = typeof finalChannel === 'string' && finalChannel.trim() !== ''
    const hasDesc = typeof finalDesc === 'string' && finalDesc.trim() !== ''
    const hasViews = finalViews !== null && String(finalViews).trim() !== ''

    const record = {
      videoId: entry.videoId,
      title: finalTitle,
      url: entry.url || (existing && existing.url) || ('https://www.youtube.com/watch?v=' + entry.videoId),
      published: entry.published || (existing && existing.published) || null,
      channel: finalChannel,
      views: finalViews,
      description: finalDesc,
      complete: Boolean(finalTitle && hasChannel && (hasDesc || hasViews)),
      capturedAt: (existing && existing.capturedAt) || Date.now(),
      exportedAt: (existing && existing.exportedAt) || null
    }
    if (existing && typeof existing.editedDescription === 'string') {
      record.editedDescription = existing.editedDescription
    }

    const ok = await putMany({ [record.videoId]: record })
    return { saved: ok, reason: ok ? 'stored' : 'error' }
  }

  /**
   * Read-modify-write `editedDescription` for a single video in IndexedDB.
   * Preserves all other fields (`exportedAt`, `complete`, original `description`, etc.).
   * If `text` matches the original `description`, removes `editedDescription` so the
   * record is no longer marked as edited.
   * @param {string} videoId
   * @param {string} text
   * @returns {Promise<{ ok: boolean, editedDescription?: string }>}
   */
  async function saveEditedDescription (videoId, text) {
    if (!videoId) return { ok: false }
    const existing = await getVideo(videoId)
    if (!existing) return { ok: false }

    const nextText = String(text ?? '')
    const original = typeof existing.description === 'string' ? existing.description : ''
    const updated = Object.assign({}, existing)

    if (nextText === original) {
      delete updated.editedDescription
    } else {
      updated.editedDescription = nextText
    }

    const ok = await putMany({ [videoId]: updated })
    return { ok: ok, editedDescription: updated.editedDescription }
  }

  /**
   * Mark a list of videoIds as exported to Obsidian (`exportedAt = Date.now()`).
   * @param {string[]} videoIds
   * @returns {Promise<number>}
   */
  async function markExported (videoIds) {
    if (!Array.isArray(videoIds) || videoIds.length === 0) return 0
    const all = await readAllFromIdb()
    const now = Date.now()
    const updates = {}
    let count = 0
    for (const id of videoIds) {
      if (all[id]) {
        updates[id] = Object.assign({}, all[id], { exportedAt: now })
        count += 1
      }
    }
    if (count > 0) {
      await putMany(updates)
    }
    return count
  }

  /**
   * Load all cached YouTube metadata entries from IndexedDB and migrate any legacy
   * string entries from chrome.storage.local[ytPublishDateCache].
   * @param {Object} legacyCacheObj
   * @returns {Promise<Object<string, Object>>}
   */
  async function loadAndMigrate (legacyCacheObj) {
    const cache = await readAllFromIdb()
    const normalize = root.ExportUtils && root.ExportUtils.normalizeYouTubeCacheEntry
    const toMigrate = {}

    if (legacyCacheObj && typeof legacyCacheObj === 'object' && normalize) {
      const legacyKeys = Object.keys(legacyCacheObj)
      for (const id of legacyKeys) {
        if (cache[id] && cache[id].complete) continue
        const norm = normalize(legacyCacheObj[id])
        if (norm) {
          cache[id] = Object.assign({ videoId: id, exportedAt: null }, norm)
          toMigrate[id] = cache[id]
        }
      }
      if (Object.keys(toMigrate).length > 0) {
        await putMany(toMigrate)
      }
      if (legacyKeys.length > 0 && typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
        try {
          chrome.storage.local.remove(LEGACY_STORAGE_KEY)
        } catch (_) {
          // Ignore cleanup errors
        }
      }
    }

    return cache
  }

  /**
   * Save a FileSystemDirectoryHandle in IndexedDB `handles` store.
   * @param {string} key
   * @param {*} handle
   * @returns {Promise<boolean>}
   */
  async function saveHandle (key, handle) {
    const db = await openDb()
    if (!db) return false
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(STORE_HANDLES, 'readwrite')
        tx.objectStore(STORE_HANDLES).put({ key: key, handle: handle, savedAt: Date.now() })
        tx.oncomplete = function () { resolve(true) }
        tx.onerror = function () { resolve(false) }
        tx.onabort = function () { resolve(false) }
      } catch (_) {
        resolve(false)
      }
    })
  }

  /**
   * Load a persisted FileSystemDirectoryHandle from IndexedDB `handles` store.
   * @param {string} key
   * @returns {Promise<*|null>}
   */
  async function loadHandle (key) {
    const db = await openDb()
    if (!db) return null
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(STORE_HANDLES, 'readonly')
        const req = tx.objectStore(STORE_HANDLES).get(key)
        req.onsuccess = function () { resolve(req.result ? req.result.handle : null) }
        req.onerror = function () { resolve(null) }
      } catch (_) {
        resolve(null)
      }
    })
  }

  root.YtCache = {
    LEGACY_STORAGE_KEY,
    getVideo,
    readAllFromIdb,
    putMany,
    saveCapturedIfNew,
    saveEditedDescription,
    markExported,
    loadAndMigrate,
    saveHandle,
    loadHandle
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
