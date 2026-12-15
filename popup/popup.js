var
  popupButtonSettings, popupThemeToggle, popupCounter, popupTextarea, popupTextareaContainer,
  popupFilterTabs, popupFilterTabsContainer, popupBlackboxStatus, popupBtnProcess,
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
var BLACKBOX_STATS_KEY = 'ytBlackboxStats'
var THEME_KEY = 'theme'

// Map of videoId -> { videoId, title, url, published, channel, views, description, complete, capturedAt, exportedAt }
var ytMetadataCache = {}
var lastFilteredItems = []
var lastResolvedHeader = ''
var lastRenderedText = ''

function ignoreRuntimeError () {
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
  popupBlackboxStatus = d.getElementById('popup-blackbox-status')
  popupBtnProcess = d.getElementById('popup-btn-process')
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

  popupBtnProcess.addEventListener('click', function () {
    chrome.tabs.create({ url: chrome.runtime.getURL('processor/processor.html') }, ignoreRuntimeError)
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

  popupFilterTabs.addEventListener('input', function () {
    updatePopup()
  })

  popupTextarea.addEventListener('input', function () {
    lastRenderedText = popupTextarea.value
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

  chrome.storage.onChanged.addListener(function (changes, areaName) {
    if (areaName !== 'local') return
    if (changes[BLACKBOX_STATS_KEY]) {
      reloadYtCacheAndUpdate()
    }
  })

  localization()
  loadInitialState()
})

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

function renderBlackboxSummary () {
  if (!popupBlackboxStatus) return
  var rows = Object.values(ytMetadataCache)
  var captured = 0
  var pending = 0
  var legacyNoTitle = 0
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i]
    if (!row || !row.videoId) continue
    if (!ExportUtils.isBlackboxReady(row)) {
      legacyNoTitle += 1
      continue
    }
    captured += 1
    if (!row.exportedAt) pending += 1
  }
  var summary = 'Caja negra: ' + pending + ' listo(s) · ' + captured + ' capturado(s)'
  if (legacyNoTitle > 0) summary += ' · ' + legacyNoTitle + ' sin título'
  popupBlackboxStatus.textContent = summary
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
    renderBlackboxSummary()
    updatePopup()
  })
}

function loadInitialState () {
  var winPromise = resolveCurrentWindowId()

  // Clean up deprecated v0.3.0 fetch/circuit-breaker keys if present
  chrome.storage.local.remove(['ytBlockedUntil', 'ytBatchState'], ignoreRuntimeError)

  chrome.storage.local.get(
    {
      options: defaultOptions.options,
      states: defaultPopupStates.states,
      [THEME_KEY]: null,
      [YT_LEGACY_CACHE_KEY]: null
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
          renderBlackboxSummary()
          updatePopup()
        })
    }
  )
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
  var formatted = ExportUtils.formatViewCount(views)
  return formatted ? formatted + ' views' : ''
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
          if (cached) {
            published = cached.published || ''
            channel = cached.channel || ''
            views = cached.views || ''
            description = typeof cached.description === 'string' ? cached.description : ''
          }
          displayPublished = published || 'desconocida'
          displayChannel = channel || 'sin capturar'
          displayViews = views ? formatViewsPreview(views) : 'sin capturar'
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
    var fullOutput = ''

    if (optionsCustomHeader) {
      var nbTabs = (userInput !== '') ? nbFilterMatch : actualNbTabs
      header = optionsCustomHeader
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/{num-tabs}/g, nbTabs)

      fullOutput += header + '\r\n\r\n'
    }
    lastResolvedHeader = header
    fullOutput += list
    lastRenderedText = fullOutput

    popupTextarea.value = fullOutput
    popupCounter.textContent = (userInput !== '') ? nbFilterMatch + ' / ' + actualNbTabs : actualNbTabs

    setSeparatorStyle()
  })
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

function showCopyNotification (messageKey) {
  if (optionsNotifications) {
    chrome.notifications.create('ExportTabsURLsPhoenix', {
      'type': 'basic',
      'title': chrome.i18n.getMessage('appName'),
      'iconUrl': '../img/icon128.png',
      'message': chrome.i18n.getMessage(messageKey)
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

/**
 * Copy full text using the modern async Clipboard API (`navigator.clipboard.writeText`),
 * avoiding DOM textarea selection truncation on large lists (~900+ videos).
 * Falls back to `execCommand('copy')` only if Clipboard API is unavailable.
 */
function copyToClipboard () {
  if (popupButtonCopy.classList.contains('disabled')) return

  var textToCopy = lastRenderedText || popupTextarea.value

  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    navigator.clipboard.writeText(textToCopy)
      .then(function () {
        showCopyNotification('copiedToClipboard')
      })
      .catch(function () {
        popupTextarea.focus()
        popupTextarea.select()
        popupTextarea.setSelectionRange(0, popupTextarea.value.length)
        var ok = d.execCommand('copy')
        showCopyNotification(ok ? 'copiedToClipboard' : 'notCopiedToClipboard')
      })
    return
  }

  popupTextarea.focus()
  popupTextarea.select()
  popupTextarea.setSelectionRange(0, popupTextarea.value.length)
  var message = d.execCommand('copy') ? 'copiedToClipboard' : 'notCopiedToClipboard'
  showCopyNotification(message)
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
  var list = lastRenderedText || popupTextarea.value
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
