var
  popupButtonSettings, popupThemeToggle, popupCounter, popupTextarea, popupTextareaContainer,
  popupFilterTabs, popupFilterTabsContainer, popupYtStatus,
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
var THEME_KEY = 'theme'
var MAX_CONCURRENT_YT_FETCHES = 2
var YT_FETCH_DELAY_MS = 200
var YT_SAVE_BATCH_SIZE = 5

// Map of videoId -> { videoId, published, channel, views, description, complete }
var ytMetadataCache = {}
var ytInFlightIds = new Set()
var ytFailedIds = new Set()
var ytFetchGeneration = 0
var lastFilteredItems = []
var lastResolvedHeader = ''

chrome.runtime.getPlatformInfo(function (info) {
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

// browser.windows is undefined on android
chrome?.windows?.getLastFocused?.(function (currentWindow) {
  if (currentWindow) currentWindowId = currentWindow.id
})

w.addEventListener('load', function () {
  popupCounter = d.getElementsByClassName('popup-counter')[0]
  popupThemeToggle = d.getElementById('popup-theme-toggle')
  popupFilterTabs = d.getElementsByClassName('popup-filter-tabs')[0]
  popupFilterTabsContainer = d.getElementsByClassName('popup-filter-tabs-container')[0]
  popupYtStatus = d.getElementById('popup-yt-status')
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
  chrome.storage.local.set({ [THEME_KEY]: next })
}

function loadInitialState () {
  chrome.storage.local.get(
    {
      options: defaultOptions.options,
      states: defaultPopupStates.states,
      [THEME_KEY]: null,
      [YT_LEGACY_CACHE_KEY]: null
    },
    async function (items) {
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

      if (typeof YtCache !== 'undefined') {
        ytMetadataCache = await YtCache.loadAndMigrate(items[YT_LEGACY_CACHE_KEY])
      } else {
        ytMetadataCache = {}
      }

      updatePopup()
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

        var meta = null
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
            meta = cached
            published = meta.published || ''
            channel = meta.channel || ''
            views = meta.views || ''
            description = typeof meta.description === 'string' ? meta.description : ''
            displayPublished = published || 'desconocida'
            displayChannel = channel || 'desconocida'
            displayViews = views ? formatViewsPreview(views) : 'desconocida'
          } else {
            // May have a migrated publish date from v0.2.17 while full metadata is still pending
            published = (cached && cached.published) || ''
            if (ytFailedIds.has(videoId)) {
              displayPublished = published || 'desconocida'
              displayChannel = 'desconocida'
              displayViews = 'desconocida'
            } else {
              displayPublished = published || '…'
              displayChannel = '…'
              displayViews = '…'
              if (!ytInFlightIds.has(videoId) && missingVideoIds.indexOf(videoId) === -1) {
                missingVideoIds.push(videoId)
              }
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

    if (isYouTubeMode && missingVideoIds.length > 0) {
      fetchMissingYouTubeMetadata(missingVideoIds)
    } else if (!isYouTubeMode || ytInFlightIds.size === 0) {
      hideYtStatus()
    }
  })
}

function showYtStatus (text) {
  if (!popupYtStatus) return
  popupYtStatus.textContent = text
  popupYtStatus.classList.remove('hidden')
}

function hideYtStatus () {
  if (!popupYtStatus) return
  popupYtStatus.textContent = ''
  popupYtStatus.classList.add('hidden')
}

function sleep (ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms) })
}

async function fetchSingleYouTubeMetadata (videoId) {
  var watchUrl = 'https://www.youtube.com/watch?v=' + encodeURIComponent(videoId)
  var response = await fetch(watchUrl, { credentials: 'omit' })
  if (!response.ok) {
    throw new Error('HTTP ' + response.status)
  }
  var html = await response.text()
  return ExportUtils.extractYouTubeMetadataFromHtml(html)
}

function fetchMissingYouTubeMetadata (videoIds) {
  var queue = videoIds.filter(function (id) {
    return !ytInFlightIds.has(id) && !(ytMetadataCache[id] && ytMetadataCache[id].complete)
  })
  if (queue.length === 0) return

  queue.forEach(function (id) { ytInFlightIds.add(id) })

  var total = queue.length
  var completed = 0
  var generation = ++ytFetchGeneration
  showYtStatus('Obteniendo metadata de YouTube… (0/' + total + ')')

  var cursor = 0
  var pendingSaveBatch = {}
  var pendingSaveCount = 0

  async function flushSaveBatch () {
    if (pendingSaveCount === 0 || typeof YtCache === 'undefined') return
    var toSave = pendingSaveBatch
    pendingSaveBatch = {}
    pendingSaveCount = 0
    await YtCache.putMany(toSave)
  }

  async function worker () {
    while (cursor < queue.length) {
      var id = queue[cursor++]
      try {
        var meta = await fetchSingleYouTubeMetadata(id)
        var prev = ytMetadataCache[id] || {}
        var hasAny = Boolean(meta.published || meta.channel || meta.views || meta.description)
        if (hasAny) {
          var entry = {
            videoId: id,
            published: meta.published || prev.published || null,
            channel: meta.channel || null,
            views: meta.views || null,
            description: typeof meta.description === 'string' ? meta.description : null,
            complete: true
          }
          ytMetadataCache[id] = entry
          pendingSaveBatch[id] = entry
          pendingSaveCount += 1
          ytFailedIds.delete(id)
          if (pendingSaveCount >= YT_SAVE_BATCH_SIZE) {
            await flushSaveBatch()
          }
        } else {
          ytFailedIds.add(id)
        }
      } catch (_) {
        ytFailedIds.add(id)
      } finally {
        ytInFlightIds.delete(id)
        completed += 1
        if (generation === ytFetchGeneration && popupYouTubeOnly.checked) {
          showYtStatus('Obteniendo metadata de YouTube… (' + completed + '/' + total + ')')
        }
      }
      if (cursor < queue.length) {
        await sleep(YT_FETCH_DELAY_MS)
      }
    }
  }

  var workerCount = Math.min(MAX_CONCURRENT_YT_FETCHES, queue.length)
  var workers = []
  for (var i = 0; i < workerCount; i++) {
    workers.push(worker())
  }

  Promise.all(workers).then(async function () {
    await flushSaveBatch()
    if (generation === ytFetchGeneration) {
      hideYtStatus()
      if (popupYouTubeOnly.checked) {
        updatePopup()
      }
    }
  })
}

function openUrlsInTabs () {
  var urlRegex = /(https?:\/\/[^\s]+)/g
  var matches = popupTextarea.value.match(urlRegex)
  if (!matches || matches.length === 0) return
  matches.forEach(function (url) {
    chrome.tabs.create({ url: url })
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
    })
  }

  popupButtonCopy.classList.add('disabled')

  setTimeout(function () {
    if (optionsNotifications) {
      chrome.notifications.clear('ExportTabsURLsPhoenix')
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
  })
}
