/**
 * Extension tab UI for processing passively captured YouTube videos ("Caja negra")
 * into Obsidian Markdown notes inside `Por-Ordenar/`.
 *
 * Primary Brave-compatible export: `obsidian://new?vault=...&file=Por-Ordenar/...&clipboard=true&silent=true`
 * (the exact mechanism used by the official Obsidian Web Clipper: zero URL length limit,
 * auto-creates `Por-Ordenar/`, zero File System Access API dependency).
 * Runs 1-by-1 with a 900 ms pause so Obsidian reads each clipboard payload cleanly without
 * opening extra browser tabs, and requires explicit confirmation before marking videos exported.
 */
'use strict'

const THEME_KEY = 'theme'
const OBSIDIAN_CONFIG_KEY = 'obsidianProcessorConfig'
const SEND_DELAY_MS = 900

let allRecords = []
let isSending = false
let stopRequested = false
let sentAwaitingConfirmation = []

function ignoreRuntimeError () {
  return chrome && chrome.runtime ? chrome.runtime.lastError : null
}

function sleep (ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}

function applySavedTheme (savedTheme) {
  const root = document.documentElement
  if (savedTheme === 'light' || savedTheme === 'dark') {
    root.dataset.theme = savedTheme
  } else {
    delete root.dataset.theme
  }
}

function setStatus (text, variant) {
  const el = document.getElementById('status-banner')
  if (!el) return
  if (!text) {
    el.textContent = ''
    el.className = 'status-banner hidden'
    return
  }
  el.textContent = text
  el.className = 'status-banner' + (variant ? ' ' + variant : '')
}

function renderConfirmBar () {
  const bar = document.getElementById('confirm-bar')
  const txt = document.getElementById('confirm-text')
  if (!bar || !txt) return
  if (sentAwaitingConfirmation.length === 0) {
    bar.classList.add('hidden')
    txt.textContent = ''
    return
  }
  const folder = getObsidianConfig().folderName
  txt.textContent = 'Se enviaron ' + sentAwaitingConfirmation.length + ' nota(s) a Obsidian (' + folder + '/). Comprueba en Obsidian que se crearon antes de marcarlas como exportadas:'
  bar.classList.remove('hidden')
}

function getObsidianConfig () {
  const vaultInput = document.getElementById('input-vault')
  const folderInput = document.getElementById('input-folder')
  return {
    vaultName: (vaultInput && vaultInput.value.trim()) || 'Main_Info',
    folderName: (folderInput && folderInput.value.trim().replace(/^\/+|\/+$/g, '')) || 'Por-Ordenar'
  }
}

function saveObsidianConfig () {
  chrome.storage.local.set({ [OBSIDIAN_CONFIG_KEY]: getObsidianConfig() }, ignoreRuntimeError)
}

function getPendingReady () {
  return allRecords.filter(function (v) { return ExportUtils.isBlackboxReady(v) && !v.exportedAt })
}

function getExportedRecords () {
  return allRecords.filter(function (v) { return Boolean(v && v.exportedAt) })
}

function getPartialRecords () {
  return allRecords.filter(function (v) {
    return v && v.videoId && !v.exportedAt && !ExportUtils.isBlackboxReady(v)
  })
}

function getRichTitlelessLegacy () {
  return getPartialRecords().filter(function (v) {
    const hasTitle = typeof v.title === 'string' && v.title.trim() !== ''
    const hasChannel = typeof v.channel === 'string' && v.channel.trim() !== ''
    return !hasTitle && hasChannel
  })
}

function renderTable () {
  const showExported = document.getElementById('chk-show-exported').checked
  const showLegacy = document.getElementById('chk-show-legacy').checked
  const tbody = document.getElementById('videos-tbody')
  const emptyState = document.getElementById('empty-state')

  const pending = getPendingReady()
  const exported = getExportedRecords()
  const partial = getPartialRecords()
  const richTitleless = getRichTitlelessLegacy()

  document.getElementById('stat-pending').textContent = String(pending.length)
  document.getElementById('stat-exported').textContent = String(exported.length)
  document.getElementById('stat-legacy').textContent = String(partial.length)
  document.getElementById('stat-total').textContent = String(allRecords.length)

  const legacyPanel = document.getElementById('legacy-panel')
  const legacyText = document.getElementById('legacy-banner-text')
  const fillBtn = document.getElementById('btn-fill-legacy-titles')
  if (partial.length > 0) {
    legacyPanel.classList.remove('hidden')
    legacyText.textContent = 'Hay ' + partial.length + ' registro(s) parciales (sin canal/vistas/descripción completa).'
    if (richTitleless.length > 0) {
      fillBtn.classList.remove('hidden')
      fillBtn.textContent = 'Completar títulos desde pestañas abiertas (' + richTitleless.length + ')'
    } else {
      fillBtn.classList.add('hidden')
    }
  } else {
    legacyPanel.classList.add('hidden')
  }

  document.getElementById('btn-send-one').disabled = isSending || pending.length === 0
  document.getElementById('btn-send-all').disabled = isSending || pending.length === 0
  document.getElementById('btn-process-zip').disabled = isSending || pending.length === 0

  const stopBtn = document.getElementById('btn-stop')
  if (isSending) {
    stopBtn.classList.remove('hidden')
  } else {
    stopBtn.classList.add('hidden')
  }

  let rowsToShow = pending.slice()
  if (showExported) rowsToShow = rowsToShow.concat(exported)
  if (showLegacy) rowsToShow = rowsToShow.concat(partial)

  tbody.textContent = ''
  if (rowsToShow.length === 0) {
    emptyState.classList.remove('hidden')
    return
  }
  emptyState.classList.add('hidden')

  for (const v of rowsToShow) {
    const ready = ExportUtils.isBlackboxReady(v)
    const hasTitle = typeof v.title === 'string' && v.title.trim() !== ''
    const tr = document.createElement('tr')

    const tdStatus = document.createElement('td')
    const badge = document.createElement('span')
    if (v.exportedAt) {
      badge.className = 'badge badge-exported'
      badge.textContent = 'Exportado'
    } else if (!ready) {
      badge.className = 'badge badge-legacy'
      badge.textContent = hasTitle ? 'Parcial' : 'Sin título'
    } else {
      badge.className = 'badge badge-pending'
      badge.textContent = 'Listo'
    }
    tdStatus.appendChild(badge)

    const tdPub = document.createElement('td')
    tdPub.textContent = v.published || '—'

    const tdChan = document.createElement('td')
    tdChan.textContent = v.channel || '—'

    const tdViews = document.createElement('td')
    tdViews.textContent = ExportUtils.formatViewCount(v.views) || '—'

    const tdTitle = document.createElement('td')
    const videoUrl = v.url || ('https://www.youtube.com/watch?v=' + v.videoId)
    if (hasTitle) {
      const a = document.createElement('a')
      a.href = videoUrl
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.textContent = v.title
      tdTitle.appendChild(a)
    } else {
      const span = document.createElement('span')
      span.className = 'title-missing'
      span.textContent = 'sin título (reabre el video) '
      const a = document.createElement('a')
      a.href = videoUrl
      a.target = '_blank'
      a.rel = 'noopener noreferrer'
      a.textContent = '[abrir en YouTube]'
      tdTitle.append(span, a)
    }

    const tdDesc = document.createElement('td')
    const descLen = typeof v.description === 'string' ? v.description.length : 0
    tdDesc.textContent = descLen > 0 ? (descLen + ' ch') : '0'

    tr.append(tdStatus, tdPub, tdChan, tdViews, tdTitle, tdDesc)
    tbody.appendChild(tr)
  }
}

async function reloadData () {
  const map = await YtCache.readAllFromIdb()
  allRecords = Object.values(map)
    .filter(function (v) { return v && v.videoId })
    .sort(function (a, b) { return (b.capturedAt || 0) - (a.capturedAt || 0) })

  renderTable()
  renderConfirmBar()
  chrome.runtime.sendMessage({ type: 'YT_BLACKBOX_REFRESH_STATS' }, ignoreRuntimeError)
}

/**
 * Fill missing titles on legacy v0.3 records locally from currently open Brave tabs
 * (ZERO network requests — reads tab.title directly from chrome.tabs.query).
 */
async function fillLegacyTitlesFromOpenTabs () {
  const legacy = getRichTitlelessLegacy()
  if (legacy.length === 0) return

  const legacyById = {}
  for (const r of legacy) legacyById[r.videoId] = r

  const tabs = await new Promise(function (resolve) {
    chrome.tabs.query({}, function (res) {
      if (ignoreRuntimeError() || !Array.isArray(res)) {
        resolve([])
        return
      }
      resolve(res)
    })
  })

  let updated = 0
  for (const tab of tabs) {
    if (!tab || !tab.url || !tab.title) continue
    const vid = ExportUtils.extractYouTubeVideoId(tab.url)
    if (!vid || !legacyById[vid]) continue

    const cleanTitle = String(tab.title).replace(/\s*-\s*YouTube\s*$/i, '').trim()
    if (!cleanTitle || cleanTitle === 'YouTube') continue

    const existing = legacyById[vid]
    const res = await YtCache.saveCapturedIfNew({
      videoId: vid,
      title: cleanTitle,
      url: 'https://www.youtube.com/watch?v=' + vid,
      published: existing.published || null,
      channel: existing.channel || null,
      views: existing.views || null,
      description: typeof existing.description === 'string' ? existing.description : null
    })
    if (res.saved) {
      updated += 1
      delete legacyById[vid]
    }
  }

  await reloadData()
  if (updated > 0) {
    setStatus('Se completaron ' + updated + ' título(s) desde tus pestañas abiertas (sin peticiones a YouTube).', 'ok')
  } else {
    setStatus('Ninguna de las pestañas abiertas coincidió con los registros sin título. Ábrelos desde el enlace [abrir en YouTube].')
  }
}

/**
 * Copy text to clipboard reliably even when this tab does NOT have window focus
 * (e.g. after Obsidian steals focus on video #1 of a 1-by-1 batch):
 * 1. MV3 Offscreen document (`chrome.offscreen` reason CLIPBOARD) — focus-independent.
 * 2. Local hidden `<textarea>` + `document.execCommand('copy')` (uses `clipboardWrite`).
 * 3. `navigator.clipboard.writeText(text)` (when focused).
 * @param {string} text
 * @returns {Promise<{ ok: boolean, error?: string }>}
 */
async function writeClipboardReliable (text) {
  const str = String(text ?? '')

  // Layer 1: MV3 Offscreen document (works without focus)
  try {
    const offRes = await new Promise(function (resolve) {
      chrome.runtime.sendMessage(
        { type: 'COPY_TO_CLIPBOARD', text: str },
        function (res) {
          const err = ignoreRuntimeError()
          if (err) {
            resolve({ ok: false, error: err.message })
            return
          }
          resolve(res || { ok: false, error: 'No response from service worker' })
        }
      )
    })
    if (offRes && offRes.ok) return { ok: true }
  } catch (_) {}

  // Layer 2: Hidden textarea + execCommand('copy') with clipboardWrite permission
  try {
    const ta = document.createElement('textarea')
    ta.value = str
    ta.style.position = 'fixed'
    ta.style.left = '-9999px'
    ta.style.top = '0'
    document.body.appendChild(ta)
    ta.focus()
    ta.select()
    ta.setSelectionRange(0, str.length)
    const ok = document.execCommand('copy')
    document.body.removeChild(ta)
    if (ok) return { ok: true }
  } catch (_) {}

  // Layer 3: Async Clipboard API fallback
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(str)
      return { ok: true }
    }
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : String(err) }
  }

  return { ok: false, error: 'All clipboard methods failed' }
}

function launchObsidianUri (uri) {
  // Clicking a hidden <a href="obsidian://..."> invokes the OS protocol handler
  // without opening extra browser tabs.
  const a = document.createElement('a')
  a.href = uri
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
}

async function sendVideosToObsidian (limit) {
  if (isSending) return
  const pending = getPendingReady()
  if (pending.length === 0) {
    setStatus('No hay videos completos pendientes para enviar.', 'ok')
    return
  }

  const batch = typeof limit === 'number' ? pending.slice(0, limit) : pending.slice()
  const cfg = getObsidianConfig()
  saveObsidianConfig()

  isSending = true
  stopRequested = false
  sentAwaitingConfirmation = []
  renderConfirmBar()
  renderTable()

  let sentCount = 0
  let clipErrors = 0

  for (let i = 0; i < batch.length; i++) {
    if (stopRequested) break
    const video = batch[i]
    const note = ExportUtils.formatObsidianNote(video)
    const uri = ExportUtils.buildObsidianUri(video, cfg)

    setStatus('Enviando a Obsidian (' + (i + 1) + '/' + batch.length + '): ' + video.title)

    const copyRes = await writeClipboardReliable(note)
    if (!copyRes.ok) {
      clipErrors += 1
      setStatus('Error escribiendo al portapapeles en el video ' + (i + 1) + ' (' + (copyRes.error || 'sin detalle') + '). No se marcó como exportado.', 'err')
      break
    }

    launchObsidianUri(uri)
    sentAwaitingConfirmation.push(video.videoId)
    sentCount += 1

    if (i + 1 < batch.length && !stopRequested) {
      await sleep(SEND_DELAY_MS)
    }
  }

  isSending = false
  renderTable()
  renderConfirmBar()

  if (clipErrors === 0) {
    const suffix = stopRequested ? ' (detenido por el usuario)' : ''
    setStatus('Enviados ' + sentCount + ' video(s) a Obsidian' + suffix + '. Verifica en ' + cfg.folderName + '/ y pulsa «Confirmar y marcar como exportados».', 'ok')
  }
}

async function confirmExported () {
  if (sentAwaitingConfirmation.length === 0) return
  const ids = sentAwaitingConfirmation.slice()
  sentAwaitingConfirmation = []
  const count = await YtCache.markExported(ids)
  await reloadData()
  setStatus('Confirmado: ' + count + ' video(s) marcados como exportados. Quedan ' + getPendingReady().length + ' pendientes.', 'ok')
}

async function processToZip () {
  const pending = getPendingReady()
  if (pending.length === 0) {
    setStatus('No hay videos listos pendientes para exportar.', 'ok')
    return
  }

  const cfg = getObsidianConfig()
  const folder = cfg.folderName
  const usedNames = new Set()
  const zipEntries = []
  const exportedIds = []

  for (const video of pending) {
    const fileName = ExportUtils.buildObsidianFileName(video)
    if (usedNames.has(fileName.toLowerCase())) continue
    usedNames.add(fileName.toLowerCase())
    zipEntries.push({
      name: folder + '/' + fileName,
      content: ExportUtils.formatObsidianNote(video)
    })
    exportedIds.push(video.videoId)
  }

  const zipBytes = ExportUtils.buildStoreZip(zipEntries)
  const blob = new Blob([zipBytes], { type: 'application/zip' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = ExportUtils.generateIsoLikeDateString() + '_' + folder + '.zip'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(function () { URL.revokeObjectURL(url) }, 2000)

  await YtCache.markExported(exportedIds)
  await reloadData()
  setStatus('ZIP descargado con ' + zipEntries.length + ' nota(s) en ' + folder + '/ y marcadas como exportadas.', 'ok')
}

window.addEventListener('load', function () {
  chrome.storage.local.get(
    { [THEME_KEY]: null, [OBSIDIAN_CONFIG_KEY]: null },
    function (items) {
      if (ignoreRuntimeError() || !items) return
      applySavedTheme(items[THEME_KEY])
      const cfg = items[OBSIDIAN_CONFIG_KEY]
      if (cfg && typeof cfg === 'object') {
        if (cfg.vaultName) document.getElementById('input-vault').value = cfg.vaultName
        if (cfg.folderName) document.getElementById('input-folder').value = cfg.folderName
      }
    }
  )

  document.getElementById('input-vault').addEventListener('change', saveObsidianConfig)
  document.getElementById('input-folder').addEventListener('change', saveObsidianConfig)

  document.getElementById('btn-refresh').addEventListener('click', function () {
    setStatus('')
    reloadData()
  })
  document.getElementById('btn-fill-legacy-titles').addEventListener('click', fillLegacyTitlesFromOpenTabs)
  document.getElementById('btn-send-one').addEventListener('click', function () {
    sendVideosToObsidian(1)
  })
  document.getElementById('btn-send-all').addEventListener('click', function () {
    sendVideosToObsidian(null)
  })
  document.getElementById('btn-stop').addEventListener('click', function () {
    stopRequested = true
  })
  document.getElementById('btn-confirm-exported').addEventListener('click', confirmExported)
  document.getElementById('btn-discard-confirm').addEventListener('click', function () {
    sentAwaitingConfirmation = []
    renderConfirmBar()
    setStatus('No se marcaron como exportados; siguen pendientes.')
  })
  document.getElementById('btn-process-zip').addEventListener('click', processToZip)
  document.getElementById('chk-show-exported').addEventListener('change', renderTable)
  document.getElementById('chk-show-legacy').addEventListener('change', renderTable)

  reloadData()
})
