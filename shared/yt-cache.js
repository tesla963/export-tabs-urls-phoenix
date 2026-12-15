/**
 * IndexedDB-backed cache for YouTube video metadata ({ published, channel, views, description, complete }).
 *
 * Why IndexedDB instead of chrome.storage.local:
 * - chrome.storage.local is capped at 10 MB without unlimitedStorage; 900+ videos with full
 *   untruncated descriptions (2-5 KB each) can approach or exceed that limit.
 * - IndexedDB provides large browser-managed storage quota with zero extra permissions and
 *   zero external libraries.
 *
 * Automatically migrates legacy v0.2.17 `chrome.storage.local.ytPublishDateCache`
 * (string dates) into IndexedDB entries `{ published, channel: null, views: null, description: null, complete: false }`.
 */
(function (root) {
  'use strict'

  const DB_NAME = 'ExportTabsYouTubeCache'
  const DB_VERSION = 1
  const STORE_NAME = 'videos'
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
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: 'videoId' })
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

  async function readAllFromIdb () {
    const db = await openDb()
    if (!db) return {}
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(STORE_NAME, 'readonly')
        const store = tx.objectStore(STORE_NAME)
        const req = store.getAll()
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
    if (keys.length === 0) return
    const db = await openDb()
    if (!db) return
    return new Promise(function (resolve) {
      try {
        const tx = db.transaction(STORE_NAME, 'readwrite')
        const store = tx.objectStore(STORE_NAME)
        for (const videoId of keys) {
          const record = Object.assign({ videoId: videoId }, entriesMap[videoId])
          store.put(record)
        }
        tx.oncomplete = function () { resolve(true) }
        tx.onerror = function () { resolve(false) }
        tx.onabort = function () { resolve(false) }
      } catch (_) {
        resolve()
      }
    })
  }

  /**
   * Load all cached YouTube metadata entries from IndexedDB and migrate any legacy
   * string entries from chrome.storage.local[ytPublishDateCache].
   * @param {Object} legacyCacheObj - value read from chrome.storage.local[ytPublishDateCache]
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
          cache[id] = Object.assign({ videoId: id }, norm)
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

  root.YtCache = {
    LEGACY_STORAGE_KEY,
    loadAndMigrate,
    putMany
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
