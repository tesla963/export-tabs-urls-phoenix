/**
 * Extension tab UI for processing passively captured YouTube videos ("Caja negra")
 * into Obsidian Markdown notes inside `Por-Ordenar/` via File System Access API
 * (or .zip download fallback).
 */
'use strict'

const HANDLE_KEY = 'obsidianVaultDir'
const THEME_KEY = 'theme'

let allVideos = []
let savedDirHandle = null

function ignoreRuntimeError () {
  return chrome && chrome.runtime ? chrome.runtime.lastError : null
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

function getPendingVideos () {
  return allVideos.filter(function (v) { return v.complete && !v.exportedAt })
}

function renderFolderLabel () {
  const label = document.getElementById('folder-label')
  if (!label) return
  if (savedDirHandle) {
    const isPorOrdenar = savedDirHandle.name.toLowerCase() === 'por-ordenar'
    label.textContent = isPorOrdenar
      ? savedDirHandle.name + '/'
      : savedDirHandle.name + '/Por-Ordenar/'
    label.classList.remove('muted')
  } else {
    label.innerHTML = 'Ninguna seleccionada (elige <code>Main_Info</code> o <code>Por-Ordenar</code>)'
    label.classList.add('muted')
  }
}

function renderTable () {
  const showExported = document.getElementById('chk-show-exported').checked
  const tbody = document.getElementById('videos-tbody')
  const emptyState = document.getElementById('empty-state')
  const pending = getPendingVideos()
  const exported = allVideos.filter(function (v) { return v.complete && Boolean(v.exportedAt) })

  document.getElementById('stat-pending').textContent = String(pending.length)
  document.getElementById('stat-exported').textContent = String(exported.length)
  document.getElementById('stat-total').textContent = String(pending.length + exported.length)

  document.getElementById('btn-process-fs').disabled = pending.length === 0
  document.getElementById('btn-process-zip').disabled = pending.length === 0

  const rowsToShow = showExported
    ? pending.concat(exported)
    : pending

  tbody.textContent = ''
  if (rowsToShow.length === 0) {
    emptyState.classList.remove('hidden')
    return
  }
  emptyState.classList.add('hidden')

  for (const v of rowsToShow) {
    const tr = document.createElement('tr')

    const tdStatus = document.createElement('td')
    const badge = document.createElement('span')
    badge.className = 'badge ' + (v.exportedAt ? 'badge-exported' : 'badge-pending')
    badge.textContent = v.exportedAt ? 'Exportado' : 'Pendiente'
    tdStatus.appendChild(badge)

    const tdPub = document.createElement('td')
    tdPub.textContent = v.published || '—'

    const tdChan = document.createElement('td')
    tdChan.textContent = v.channel || '—'

    const tdViews = document.createElement('td')
    tdViews.textContent = ExportUtils.formatViewCount(v.views) || '—'

    const tdTitle = document.createElement('td')
    const a = document.createElement('a')
    a.href = v.url || ('https://www.youtube.com/watch?v=' + v.videoId)
    a.target = '_blank'
    a.rel = 'noopener noreferrer'
    a.textContent = v.title || v.videoId
    tdTitle.appendChild(a)

    const tdDesc = document.createElement('td')
    const descLen = typeof v.description === 'string' ? v.description.length : 0
    tdDesc.textContent = descLen > 0 ? (descLen + ' ch') : '0'

    tr.append(tdStatus, tdPub, tdChan, tdViews, tdTitle, tdDesc)
    tbody.appendChild(tr)
  }
}

async function reloadData () {
  const map = await YtCache.readAllFromIdb()
  allVideos = Object.values(map)
    .filter(function (v) { return v && v.videoId && v.complete })
    .sort(function (a, b) { return (b.capturedAt || 0) - (a.capturedAt || 0) })

  savedDirHandle = await YtCache.loadHandle(HANDLE_KEY)
  renderFolderLabel()
  renderTable()

  chrome.runtime.sendMessage({ type: 'YT_BLACKBOX_REFRESH_STATS' }, ignoreRuntimeError)
}

async function pickFolder () {
  if (typeof window.showDirectoryPicker !== 'function') {
    setStatus('Este navegador no soporta File System Access API. Usa «Descargar .zip (Por-Ordenar)».', 'err')
    return null
  }
  try {
    const handle = await window.showDirectoryPicker({
      id: 'obsidian-vault',
      mode: 'readwrite'
    })
    savedDirHandle = handle
    await YtCache.saveHandle(HANDLE_KEY, handle)
    renderFolderLabel()
    setStatus('Carpeta seleccionada: ' + handle.name, 'ok')
    return handle
  } catch (err) {
    if (err && err.name === 'AbortError') return null
    setStatus('No se pudo seleccionar la carpeta: ' + (err && err.message ? err.message : String(err)), 'err')
    return null
  }
}

async function ensureWritePermission (dirHandle) {
  const opts = { mode: 'readwrite' }
  if ((await dirHandle.queryPermission(opts)) === 'granted') return true
  return (await dirHandle.requestPermission(opts)) === 'granted'
}

async function fileExistsInDir (dirHandle, fileName) {
  try {
    await dirHandle.getFileHandle(fileName, { create: false })
    return true
  } catch (err) {
    if (err && err.name === 'NotFoundError') return false
    throw err
  }
}

async function processToFolder () {
  const pending = getPendingVideos()
  if (pending.length === 0) {
    setStatus('No hay videos pendientes para procesar.', 'ok')
    return
  }

  let baseHandle = savedDirHandle
  if (!baseHandle) {
    baseHandle = await pickFolder()
    if (!baseHandle) return
  }

  let granted = false
  try {
    granted = await ensureWritePermission(baseHandle)
  } catch (_) {
    granted = false
  }
  if (!granted) {
    setStatus('Permiso de escritura denegado sobre la carpeta. Vuelve a elegirla para conceder acceso.', 'err')
    return
  }

  let targetDir = baseHandle
  try {
    if (baseHandle.name.toLowerCase() !== 'por-ordenar') {
      targetDir = await baseHandle.getDirectoryHandle('Por-Ordenar', { create: true })
    }
  } catch (err) {
    setStatus('No se pudo abrir/crear la carpeta Por-Ordenar: ' + (err && err.message ? err.message : String(err)), 'err')
    return
  }

  let created = 0
  let skippedExisting = 0
  let errors = 0

  document.getElementById('btn-process-fs').disabled = true
  setStatus('Procesando ' + pending.length + ' video(s) hacia Por-Ordenar/…')

  for (let i = 0; i < pending.length; i++) {
    const video = pending[i]
    const fileName = ExportUtils.buildObsidianFileName(video)
    try {
      const exists = await fileExistsInDir(targetDir, fileName)
      if (exists) {
        skippedExisting += 1
        await YtCache.markExported([video.videoId])
      } else {
        const noteContent = ExportUtils.formatObsidianNote(video)
        const fileHandle = await targetDir.getFileHandle(fileName, { create: true })
        const writable = await fileHandle.createWritable()
        await writable.write(noteContent)
        await writable.close()
        created += 1
        await YtCache.markExported([video.videoId])
      }
    } catch (_) {
      errors += 1
    }
    setStatus('Procesando… (' + (i + 1) + '/' + pending.length + ')')
  }

  await reloadData()
  const remaining = getPendingVideos().length
  const summary = 'Listo: ' + created + ' creadas, ' + skippedExisting + ' omitidas (ya existían), ' + errors + ' errores. Quedan ' + remaining + ' pendientes.'
  setStatus(summary, errors > 0 ? 'err' : 'ok')
}

async function processToZip () {
  const pending = getPendingVideos()
  if (pending.length === 0) {
    setStatus('No hay videos pendientes para exportar.', 'ok')
    return
  }

  const usedNames = new Set()
  const zipEntries = []
  const exportedIds = []

  for (const video of pending) {
    const fileName = ExportUtils.buildObsidianFileName(video)
    if (usedNames.has(fileName.toLowerCase())) continue
    usedNames.add(fileName.toLowerCase())
    zipEntries.push({
      name: 'Por-Ordenar/' + fileName,
      content: ExportUtils.formatObsidianNote(video)
    })
    exportedIds.push(video.videoId)
  }

  const zipBytes = ExportUtils.buildStoreZip(zipEntries)
  const blob = new Blob([zipBytes], { type: 'application/zip' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = ExportUtils.generateIsoLikeDateString() + '_Por-Ordenar.zip'
  a.style.display = 'none'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  setTimeout(function () { URL.revokeObjectURL(url) }, 2000)

  await YtCache.markExported(exportedIds)
  await reloadData()
  setStatus('ZIP descargado con ' + zipEntries.length + ' nota(s) en Por-Ordenar/ y marcadas como exportadas.', 'ok')
}

window.addEventListener('load', function () {
  chrome.storage.local.get({ [THEME_KEY]: null }, function (items) {
    if (!ignoreRuntimeError() && items) {
      applySavedTheme(items[THEME_KEY])
    }
  })

  document.getElementById('btn-refresh').addEventListener('click', function () {
    setStatus('')
    reloadData()
  })
  document.getElementById('btn-pick-folder').addEventListener('click', pickFolder)
  document.getElementById('btn-process-fs').addEventListener('click', processToFolder)
  document.getElementById('btn-process-zip').addEventListener('click', processToZip)
  document.getElementById('chk-show-exported').addEventListener('change', renderTable)

  reloadData()
})
