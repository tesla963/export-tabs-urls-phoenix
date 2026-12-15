var
  popupButtonSettings, popupThemeToggle, popupCounter, popupTextarea, popupTextareaContainer,
  popupFilterTabs, popupFilterTabsContainer, popupYtBar, popupYtStatus, popupYtFetchBtn,
  popupButtonCopy, popupButtonExport, popupButtonExportHtml,
  popupButtonExportCsv, popupButtonExportJson, popupButtonExportMd,
  popupCustomFileName,
  popupFormat, popupLabelFormatTitles, popupLabelFormatCustom, popupLimitWindow, popupYouTubeOnly,
  currentWindowId, os,
  optionsIgnoreNonHTTP, optionsIgnorePinned, optionsFormatCustom, optionsFilterTabs, optionsCustomHeader,
  optionsNotifications

var defaultPopupStates = {
  'states': {
    format: false,
    popupLimitWindow: false,
    youtubeOnly: false
  }
}

var YT_LEGACY_CACHE_KEY = 'ytPublishDateCache'
var YT_BLOCKED_UNTIL_KEY = 'ytBlockedUntil'
var YT_BATCH_STATE_KEY = 'ytBatchState'
var THEME_KEY = 'theme'

var YT_MAX_BATCH_PER_CLICK = 20
var YT_STALE_BATCH_MS = 2 * 60 * 1000 // 2 minutes

// Map of videoId -> { videoId, published, channel, views, description, complete }
var ytMetadataCache = {}
var ytBlockedUntil = 0
var ytBatchState = { active: false, completed: 0, total: 0, updatedAt: 0 }
var pendingMissingVideoIds = []
var lastFilteredItems = []
var lastResolvedHeader = ''

function ignoreRuntimeError () {
  // Reading chrome.runtime.lastError prevents Chromium from logging "Unchecked runtime.lastError"
  return chrome && chrome.runtime ? chrome.runtime.lastError : null
}

chrome.runtime.getPlatformInfo(function (info) {
  if (ignoreRuntimeError() || !info) return
  os = info.os
  if (os === 'android') {
    const meta = document.createElement('meta')
    meta.setAttribute('name', 'viewport')
    meta.setAttribute('content', 'width=device-width, initial-scale=0.9, user-scalable=no')
    document.head.append(meta)
    const settingsBtn = document.querySelector('.popup-button-settings')
    if (settingsBtn) settingsBtn.style.display = 'none'
  }
})

w.addEventListener('load', function () {
  popupCounter = d.getElementsByClassName('popup-counter')[0]
  popupThemeToggle = d.getElementById('popup-theme-toggle')
  popupFilterTabs = d.getElementsByClassName('popup-filter-tabs')[0]
  popupFilterTabsContainer = d.getElementsByClassName('popup-filter-tabs-container')[0]
  popupYtBar = d.getElementById('popup-yt-bar')
  popupYtStatus = d.getElementById('popup-yt-status')
  popupYtFetchBtn = d.getElementById('popup-yt-fetch-btn')
  popupTextarea = d.getElementsByClassName('popup-textarea')[0]
  popupTextareaContainer = d.getElementsByClassName('popup-textarea-container')[0]
  popupFormat = d.getElementById('popup-format')
  popupLabelFormatTitles = d.getElementsByClassName('popup-label-format-titles')[0]
  popupLabelFormatCustom = d.getElementsByClassName('popup-label-format-custom')[0]
  popupLimitWindow = d.getElementById('popup-limit-window')
  popupYouTubeOnly = d.getElementById('popup-youtube-only')
  popupCustomFileName = d.getElementById('popup-custom-file-name')
  popupButtonCopy = d.getElementsByClassName('popup-button-copy')[0]
  popupButtonExport = d.getElementsByClassName('popup-button-export')[0]
  popupButtonExportHtml = d.getElementsByClassName('popup-button-export-html')[0]
  popupButtonExportCsv = d.getElementsByClassName('popup-button-export-csv')[0]
  popupButtonExportJson = d.getElementsByClassName('popup-button-export-json')[0]
  popupButtonExportMd = d.getElementsByClassName('popup-button-export-md')[0]
  popupButtonSettings = d.getElementsByClassName('popup-button-settings')[0]

  popupCounter.addEventListener('click', function () {
    openUrlsInTabs()
  })

  popupThemeToggle.addEventListener('click', function () {
    toggleTheme()
  })

  popupButtonSettings.addEventListener('click', function () {
    chrome.runtime.openOptionsPage()
  })

  popupFormat.addEventListener('change', function () {
    savePopupStates()
    updatePopup()
  })

  popupLimitWindow.addEventListener('change', function () {
    savePopupStates()
    updatePopup()
  })

  popupYouTubeOnly.addEventListener('change', function () {
    savePopupStates()
    updatePopup()
  })

  popupYtFetchBtn.addEventListener('click', function () {
    startManualYouTubeBatch()
  })

  popupFilterTabs.addEventListener('input', function () {
    updatePopup()
  })

  popupButtonCopy.addEventListener('click', function () {
    copyToClipboard()
  })

  popupButtonExport.addEventListener('click', function () {
    downloadTxt()
  })

  popupButtonExportHtml.addEventListener('click', function () {
    downloadHTML()
  })

  popupButtonExportCsv.addEventListener('click', function () {
    downloadCsv()
  })

  popupButtonExportJson.addEventListener('click', function () {
    downloadJson()
  })

  popupButtonExportMd.addEventListener('click', function () {
    downloadMarkdown()
  })

  // Stay in sync with background service worker progress and circuit breaker
  chrome.storage.onChanged.addListener(function (changes, areaName) {
    if (areaName !== 'local') return
    var needsRefresh = false
    if (changes[YT_BLOCKED_UNTIL_KEY]) {
      ytBlockedUntil = typeof changes[YT_BLOCKED_UNTIL_KEY].newValue === 'number'
        ? changes[YT_BLOCKED_UNTIL_KEY].newValue
        : 0
      needsRefresh = true
    }
    if (changes[YT_BATCH_STATE_KEY]) {
      ytBatchState = normalizeBatchState(changes[YT_BATCH_STATE_KEY].newValue)
      needsRefresh = true
    }
    if (needsRefresh) {
      reloadYtCacheAndUpdate()
    }
  })

  localization()
  loadInitialState()
})

function normalizeBatchState (raw) {
  if (!raw || typeof raw !== 'object') {
    return { active: false, completed: 0, total: 0, updatedAt: 0 }
  }
  var updatedAt = typeof raw.updatedAt === 'number' ? raw.updatedAt : 0
  var isStale = raw.active && updatedAt > 0 && (Date.now() - updatedAt > YT_STALE_BATCH_MS)
  return {
    active: Boolean(raw.active) && !isStale,
    completed: typeof raw.completed === 'number' ? raw.completed : 0,
    total: typeof raw.total === 'number' ? raw.total : 0,
    updatedAt: updatedAt
  }
}

function getEffectiveTheme (savedTheme) {
  if (savedTheme === 'light' || savedTheme === 'dark') return savedTheme
  return w.matchMedia && w.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

function applyTheme (savedTheme) {
  var root = d.documentElement
  if (savedTheme === 'light' || savedTheme === 'dark') {
    root.dataset.theme = savedTheme
  } else {
    delete root.dataset.theme
  }
  var effective = getEffectiveTheme(savedTheme)
  if (popupThemeToggle) {
    popupThemeToggle.textContent = effective === 'dark' ? '☀️' : '🌙'
    popupThemeToggle.title = effective === 'dark' ? 'Cambiar a modo claro' : 'Cambiar a modo oscuro'
  }
}

function toggleTheme () {
  var current = d.documentElement.dataset.theme || getEffectiveTheme(null)
  var next = current === 'dark' ? 'light' : 'dark'
  applyTheme(next)
  chrome.storage.local.set({ [THEME_KEY]: next }, ignoreRuntimeError)
}

function resolveCurrentWindowId () {
  return new Promise(function (resolve) {
    if (!chrome || !chrome.windows || !chrome.windows.getLastFocused) {
      resolve(undefined)
      return
    }
    chrome.windows.getLastFocused(function (win) {
      if (ignoreRuntimeError() || !win) {
        resolve(undefined)
        return
      }
      resolve(win.id)
    })
  })
}

function reloadYtCacheAndUpdate () {
  var p = typeof YtCache !== 'undefined'
    ? YtCache.loadAndMigrate(null)
    : Promise.resolve(ytMetadataCache)
  p.then(function (loaded) {
    if (loaded) ytMetadataCache = loaded
  }).catch(function () {
    // Keep existing in-memory cache
  }).then(function () {
    updatePopup()
  })
}

function loadInitialState () {
  var winPromise = resolveCurrentWindowId()

  chrome.storage.local.get(
    {
      options: defaultOptions.options,
      states: defaultPopupStates.states,
      [THEME_KEY]: null,
      [YT_LEGACY_CACHE_KEY]: null,
      [YT_BLOCKED_UNTIL_KEY]: 0,
      [YT_BATCH_STATE_KEY]: null
    },
    function (items) {
      if (ignoreRuntimeError() || !items) {
        winPromise.then(function (wid) {
          currentWindowId = wid
          updatePopup()
        })
        return
      }
      var opts = Object.assign({}, defaultOptions.options, items.options || {})
      optionsIgnoreNonHTTP = opts.ignoreNonHTTP
      optionsIgnorePinned = opts.ignorePinned
      optionsFormatCustom = opts.formatCustom
      optionsFilterTabs = opts.filterTabs
      optionsCustomHeader = opts.customHeader
      optionsNotifications = opts.enableNotifications

      var states = Object.assign({}, defaultPopupStates.states, items.states || {})
      popupLimitWindow.checked = Boolean(states.popupLimitWindow)
      popupFormat.checked = Boolean(states.format)
      popupYouTubeOnly.checked = Boolean(states.youtubeOnly)

      ytBlockedUntil = typeof items[YT_BLOCKED_UNTIL_KEY] === 'number' ? items[YT_BLOCKED_UNTIL_KEY] : 0
      ytBatchState = normalizeBatchState(items[YT_BATCH_STATE_KEY])

      applyTheme(items[THEME_KEY])

      var cachePromise = typeof YtCache !== 'undefined'
        ? YtCache.loadAndMigrate(items[YT_LEGACY_CACHE_KEY])
        : Promise.resolve({})

      Promise.all([winPromise, cachePromise])
        .then(function (results) {
          currentWindowId = results[0]
          ytMetadataCache = results[1] || {}
        })
        .catch(function () {
          ytMetadataCache = {}
        })
        .then(function () {
          updatePopup()
        })
    }
  )
}

function isYouTubeBlocked () {
  return ytBlockedUntil > Date.now()
}

function getBlockedRemainingMinutes () {
  return Math.max(1, Math.ceil((ytBlockedUntil - Date.now()) / 60000))
}

function renderYtBar () {
  if (!popupYtBar || !popupYtStatus || !popupYtFetchBtn) return

  if (!popupYouTubeOnly || !popupYouTubeOnly.checked) {
    popupYtBar.classList.add('hidden')
    popupYtBar.classList.remove('yt-bar-blocked')
    popupYtStatus.textContent = ''
    popupYtFetchBtn.classList.add('hidden')
    popupYtFetchBtn.textContent = ''
    return
  }

  if (isYouTubeBlocked()) {
    var mins = getBlockedRemainingMinutes()
    popupYtBar.classList.remove('hidden')
    popupYtBar.classList.add('yt-bar-blocked')
    popupYtStatus.textContent = 'YouTube pidió verificación anti-bot; se detuvo la consulta (pausa ~' + mins + ' min).'
    popupYtFetchBtn.classList.add('hidden')
    popupYtFetchBtn.textContent = ''
    popupYtFetchBtn.disabled = true
    return
  }

  popupYtBar.classList.remove('yt-bar-blocked')

  if (ytBatchState.active) {
    popupYtBar.classList.remove('hidden')
    popupYtStatus.textContent = 'Obteniendo metadata de YouTube… (' + ytBatchState.completed + '/' + ytBatchState.total + ')'
    popupYtFetchBtn.classList.add('hidden')
    popupYtFetchBtn.textContent = ''
    popupYtFetchBtn.disabled = true
    return
  }

  var missingCount = pendingMissingVideoIds.length
  if (missingCount > 0) {
    var batchSize = Math.min(YT_MAX_BATCH_PER_CLICK, missingCount)
    popupYtBar.classList.remove('hidden')
    popupYtStatus.textContent = 'Sin datos completos: ' + missingCount + ' video(s).'
    popupYtFetchBtn.textContent = missingCount > YT_MAX_BATCH_PER_CLICK
      ? 'Obtener datos faltantes (' + batchSize + ' de ' + missingCount + ')'
      : 'Obtener datos faltantes (' + missingCount + ')'
    popupYtFetchBtn.classList.remove('hidden')
    popupYtFetchBtn.disabled = false
    return
  }

  popupYtBar.classList.add('hidden')
  popupYtStatus.textContent = ''
  popupYtFetchBtn.classList.add('hidden')
  popupYtFetchBtn.textContent = ''
}

function buildFilterMatcher (needle) {
  if (!needle) {
    popupFilterTabs.classList.remove('invalid-regex')
    return null
  }
  try {
    var regex = new RegExp(needle, 'i')
    popupFilterTabs.classList.remove('invalid-regex')
    return function (haystack) {
      return haystack.some(function (element) {
        return regex.test(element || '')
      })
    }
  } catch (_) {
    // Invalid regex: mark input and fall back to plain case-insensitive substring match
    popupFilterTabs.classList.add('invalid-regex')
    var lower = needle.toLowerCase()
    return function (haystack) {
      return haystack.some(function (element) {
        return String(element || '').toLowerCase().includes(lower)
      })
    }
  }
}

function formatViewsPreview (views) {
  if (!views) return ''
  var num = Number(views)
  if (!Number.isNaN(num) && Number.isFinite(num)) {
    return num.toLocaleString('en-US') + ' views'
  }
  return String(views)
}

function updatePopup () {
  chrome.tabs.query({}, function (tabs) {
    if (ignoreRuntimeError() || !Array.isArray(tabs)) return

    var list = ''
    var header = ''
    var isYouTubeMode = popupYouTubeOnly.checked
    var format = '{url}\r\n'
    var actualNbTabs = 0
    var nbFilterMatch = 0
    var userInput = popupFilterTabs.value
    var matcher = buildFilterMatcher(userInput)
    var filteredItems = []
    var missingVideoIds = []

    if (popupFormat.checked) format = '{title}\r\n{url}\r\n\r\n'

    if (optionsFormatCustom) {
      popupLabelFormatTitles.classList.add('hidden')
      popupLabelFormatCustom.classList.remove('hidden')

      if (popupFormat.checked) {
        format = optionsFormatCustom.replace(/\\n/g, '\n').replace(/\\r/g, '\r')
      }
    } else {
      popupLabelFormatTitles.classList.remove('hidden')
      popupLabelFormatCustom.classList.add('hidden')
    }

    if (optionsFilterTabs) {
      popupFilterTabsContainer.classList.remove('hidden')
    } else {
      popupFilterTabsContainer.classList.add('hidden')
    }

    for (var i = 0; i < tabs.length; i++) {
      var tabWindowId = tabs[i].windowId
      var tabPinned = tabs[i].pinned
      var tabURL = tabs[i].url || ''
      var tabTitle = tabs[i].title || ''

      if (optionsIgnorePinned && tabPinned) continue
      if (popupLimitWindow.checked && currentWindowId !== undefined && tabWindowId !== currentWindowId) continue
      if (optionsIgnoreNonHTTP && !tabURL.startsWith('http')) continue

      var videoId = null
      if (isYouTubeMode) {
        videoId = ExportUtils.extractYouTubeVideoId(tabURL)
        if (!videoId) continue
      }

      actualNbTabs += 1

      if (!matcher || matcher([tabTitle, tabURL])) {
        nbFilterMatch += 1

        var published = ''
        var channel = ''
        var views = ''
        var description = ''
        var displayPublished = ''
        var displayChannel = ''
        var displayViews = ''

        if (isYouTubeMode) {
          var cached = ytMetadataCache[videoId]
          if (cached && cached.complete) {
            published = cached.published || ''
            channel = cached.channel || ''
            views = cached.views || ''
            description = typeof cached.description === 'string' ? cached.description : ''
            displayPublished = published || 'desconocida'
            displayChannel = channel || 'desconocida'
            displayViews = views ? formatViewsPreview(views) : 'desconocida'
          } else {
            // Preserve migrated publish date from v0.2.17 without auto-fetching
            published = (cached && cached.published) || ''
            displayPublished = published || 'desconocida'
            displayChannel = 'pendiente'
            displayViews = 'pendiente'
            if (missingVideoIds.indexOf(videoId) === -1) {
              missingVideoIds.push(videoId)
            }
          }
        }

        filteredItems.push({
          title: tabTitle,
          url: tabURL,
          windowId: tabWindowId,
          videoId: videoId,
          published: published,
          channel: channel,
          views: views,
          description: description
        })

        var formattedTitle = tabTitle
        if (/<\/?[a-zA-Z]+\/?>/.test(format)) {
          formattedTitle = ExportUtils.escapeHtml(tabTitle)
        }

        if (isYouTubeMode && !(optionsFormatCustom && popupFormat.checked)) {
          list += '[' + displayPublished + '] ' + tabTitle + ' | ' + displayChannel + ' | ' + displayViews + '\r\n' + tabURL + '\r\n\r\n'
        } else {
          list += format
            .replace(/{title}/g, formattedTitle)
            .replace(/{url}/g, tabURL)
            .replace(/{window-id}/g, tabWindowId)
            .replace(/{published}/g, displayPublished)
            .replace(/{channel}/g, displayChannel)
            .replace(/{views}/g, displayViews)
            .replace(/{description}/g, description)
        }
      }
    }

    lastFilteredItems = filteredItems
    pendingMissingVideoIds = missingVideoIds
    popupTextarea.value = ''

    if (optionsCustomHeader) {
      var nbTabs = (userInput !== '') ? nbFilterMatch : actualNbTabs
      header = optionsCustomHeader
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/{num-tabs}/g, nbTabs)

      popupTextarea.value += header + '\r\n\r\n'
    }
    lastResolvedHeader = header

    popupTextarea.value += list
    popupCounter.textContent = (userInput !== '') ? nbFilterMatch + ' / ' + actualNbTabs : actualNbTabs

    setSeparatorStyle()
    renderYtBar()
  })
}

function startManualYouTubeBatch () {
  if (ytBatchState.active || isYouTubeBlocked()) {
    renderYtBar()
    return
  }
  var batch = pendingMissingVideoIds.slice(0, YT_MAX_BATCH_PER_CLICK)
  if (batch.length === 0) {
    renderYtBar()
    return
  }

  ytBatchState = { active: true, completed: 0, total: batch.length, updatedAt: Date.now() }
  renderYtBar()

  chrome.runtime.sendMessage(
    { type: 'YT_START_BATCH', videoIds: batch },
    function () {
      if (ignoreRuntimeError()) {
        ytBatchState = { active: false, completed: 0, total: 0, updatedAt: 0 }
        renderYtBar()
      }
    }
  )
}

function openUrlsInTabs () {
  var urlRegex = /(https?:\/\/[^\s]+)/g
  var matches = popupTextarea.value.match(urlRegex)
  if (!matches || matches.length === 0) return
  matches.forEach(function (url) {
    chrome.tabs.create({ url: url }, ignoreRuntimeError)
  })
}

function setSeparatorStyle () {
  if (hasScrollbar(popupTextarea)) {
    popupTextareaContainer.classList.add('has-scrollbar')
  } else {
    popupTextareaContainer.classList.remove('has-scrollbar')
  }
}

function copyToClipboard () {
  if (popupButtonCopy.classList.contains('disabled')) return

  popupTextarea.select()

  var message = d.execCommand('copy') ? 'copiedToClipboard' : 'notCopiedToClipboard'

  if (optionsNotifications) {
    chrome.notifications.create('ExportTabsURLsPhoenix', {
      'type': 'basic',
      'title': chrome.i18n.getMessage('appName'),
      'iconUrl': '../img/icon128.png',
      'message': chrome.i18n.getMessage(message)
    }, ignoreRuntimeError)
  }

  popupButtonCopy.classList.add('disabled')

  setTimeout(function () {
    if (optionsNotifications) {
      chrome.notifications.clear('ExportTabsURLsPhoenix', ignoreRuntimeError)
    }
    popupButtonCopy.classList.remove('disabled')
  }, 3000)
}

function sanitizeFileName (name) {
  return String(name || '')
    .replace(/[\\/:*?"<>|\r\n]+/g, '_')
    .trim()
}

function generateFileName (headerText) {
  if (popupCustomFileName.value && popupCustomFileName.value.trim()) {
    return sanitizeFileName(popupCustomFileName.value)
  }
  if (optionsCustomHeader && headerText) {
    var safeHeader = sanitizeFileName(headerText)
    if (safeHeader) return safeHeader + '_ExportTabsURLs'
  }
  return ExportUtils.generateIsoLikeDateString() + '_ExportTabsURLsPhoenix'
}

function triggerFileDownload (content, extension, mimeType) {
  var blob = new Blob([content], { type: mimeType + ';charset=utf-8' })
  var url = URL.createObjectURL(blob)
  var element = d.createElement('a')
  element.href = url
  element.download = generateFileName(lastResolvedHeader) + '.' + extension
  element.style.display = 'none'
  d.body.appendChild(element)
  element.click()
  d.body.removeChild(element)
  setTimeout(function () { URL.revokeObjectURL(url) }, 1000)
}

function downloadTxt () {
  var list = popupTextarea.value
  // fix inconsistent behaviour on Windows, see https://github.com/alct/export-tabs-urls/issues/2
  if (os === 'win') list = list.replace(/\r?\n/g, '\r\n')
  triggerFileDownload(list, 'txt', 'text/plain')
}

function downloadHTML () {
  var html = ExportUtils.formatNetscapeHtml(lastFilteredItems, {
    headerText: optionsCustomHeader ? lastResolvedHeader : '',
    isYouTubeMode: popupYouTubeOnly.checked
  })
  triggerFileDownload(html, 'html', 'text/html')
}

function downloadCsv () {
  var csv = ExportUtils.formatCsv(lastFilteredItems, popupYouTubeOnly.checked)
  triggerFileDownload(csv, 'csv', 'text/csv')
}

function downloadJson () {
  var json = ExportUtils.formatJson(lastFilteredItems, popupYouTubeOnly.checked)
  triggerFileDownload(json, 'json', 'application/json')
}

function downloadMarkdown () {
  var md = ExportUtils.formatMarkdown(lastFilteredItems, popupYouTubeOnly.checked)
  triggerFileDownload(md, 'md', 'text/markdown')
}

function savePopupStates () {
  chrome.storage.local.set({
    'states': {
      format: popupFormat.checked,
      popupLimitWindow: popupLimitWindow.checked,
      youtubeOnly: popupYouTubeOnly.checked
    }
  }, ignoreRuntimeError)
}
