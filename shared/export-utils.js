/**
 * Pure helper utilities for Export Tabs URLs Phoenix (v0.3.0):
 * - HTML / CSV (RFC 4180) / Markdown escaping
 * - YouTube video URL detection and full metadata extraction
 *   (published date, channel/author, view count, full untruncated description)
 * - Cache entry migration (v0.2.17 string date -> v0.3.0 metadata object)
 * - Export format generators (CSV, JSON, Markdown, Netscape HTML)
 * - ISO-like local timestamp for default filenames
 *
 * Works in browser extension pages (globalThis.ExportUtils) and in Node/JSC CLI.
 */
(function (root) {
  'use strict'

  const YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/
  const OBSIDIAN_DESCRIPTION_SUMMARY_LIMIT = 600

  /**
   * Escape HTML special characters (&, <, >, ", ').
   * @param {*} value
   * @returns {string}
   */
  function escapeHtml (value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;')
  }

  /**
   * Escape a single CSV field per RFC 4180.
   * Wraps in double quotes if the value contains a comma, double quote, CR, or LF,
   * doubling internal double quotes. Preserves multiline descriptions safely.
   * @param {*} value
   * @returns {string}
   */
  function escapeCsvField (value) {
    const str = String(value ?? '')
    if (/[",\r\n]/.test(str)) {
      return '"' + str.replace(/"/g, '""') + '"'
    }
    return str
  }

  /**
   * Escape text for safe inclusion inside a Markdown table cell.
   * @param {*} value
   * @returns {string}
   */
  function escapeMarkdownCell (value) {
    return String(value ?? '')
      .replace(/\r?\n/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/\|/g, '\\|')
      .trim()
  }

  /**
   * Extract a YouTube video ID from supported video URLs.
   *
   * Supported URL patterns:
   * - https://(www.|m.|music.)?youtube.com/watch?v=<11-char-id>
   * - https://youtu.be/<11-char-id>
   * - https://(www.|m.)?youtube.com/shorts/<11-char-id>
   * - https://(www.|m.)?youtube.com/live/<11-char-id>
   *
   * Non-video YouTube pages (home, channel, search, playlists without v=) return null.
   *
   * @param {string} rawUrl
   * @returns {string|null}
   */
  function extractYouTubeVideoId (rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return null
    let parsed
    try {
      parsed = new URL(rawUrl)
    } catch (_) {
      return null
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null

    const host = parsed.hostname.toLowerCase()
    const pathParts = parsed.pathname.split('/').filter(Boolean)
    let id = null

    if (host === 'youtu.be' || host === 'www.youtu.be') {
      id = pathParts[0] || null
    } else if (
      host === 'youtube.com' ||
      host === 'www.youtube.com' ||
      host === 'm.youtube.com' ||
      host === 'music.youtube.com'
    ) {
      if (parsed.pathname === '/watch') {
        id = parsed.searchParams.get('v')
      } else if ((pathParts[0] === 'shorts' || pathParts[0] === 'live') && pathParts[1]) {
        id = pathParts[1]
      }
    }

    return id && YT_VIDEO_ID_RE.test(id) ? id : null
  }

  /**
   * Extract and JSON.parse a balanced `{...}` object immediately following a marker regex
   * in an HTML script tag (e.g. `ytInitialPlayerResponse = {...}` or `ytInitialData = {...}`).
   * Handles strings, escaped quotes, and nested braces accurately.
   * @param {string} html
   * @param {RegExp} markerRegex
   * @returns {Object|null}
   */
  function extractJsonObjectAfterMarker (html, markerRegex) {
    if (!html || typeof html !== 'string') return null
    const match = markerRegex.exec(html)
    if (!match) return null

    const start = html.indexOf('{', match.index + match[0].length - 1)
    if (start === -1) return null

    let depth = 0
    let inString = false
    let escaped = false

    for (let i = start; i < html.length; i++) {
      const ch = html[i]
      if (inString) {
        if (escaped) {
          escaped = false
        } else if (ch === '\\') {
          escaped = true
        } else if (ch === '"') {
          inString = false
        }
      } else {
        if (ch === '"') {
          inString = true
        } else if (ch === '{') {
          depth += 1
        } else if (ch === '}') {
          depth -= 1
          if (depth === 0) {
            try {
              return JSON.parse(html.slice(start, i + 1))
            } catch (_) {
              return null
            }
          }
        }
      }
    }
    return null
  }

  /**
   * Extract the YYYY-MM-DD publication date from a YouTube watch page HTML response.
   * Checks ytInitialPlayerResponse microformat fields first, then meta/JSON-LD fallbacks.
   * @param {string} html
   * @returns {string|null}
   */
  function extractPublishDateFromYouTubeHtml (html) {
    if (!html || typeof html !== 'string') return null

    const patterns = [
      /"publishDate"\s*:\s*"(\d{4}-\d{2}-\d{2})(?:[^"]*)"/,
      /"uploadDate"\s*:\s*"(\d{4}-\d{2}-\d{2})(?:[^"]*)"/,
      /<meta[^>]+itemprop=["']datePublished["'][^>]+content=["'](\d{4}-\d{2}-\d{2})[^"']*["']/i,
      /<meta[^>]+content=["'](\d{4}-\d{2}-\d{2})[^"']*["'][^>]+itemprop=["']datePublished["']/i,
      /"datePublished"\s*:\s*"(\d{4}-\d{2}-\d{2})(?:[^"]*)"/
    ]

    for (const re of patterns) {
      const m = html.match(re)
      if (m && m[1]) return m[1]
    }
    return null
  }

  /**
   * Normalize a date string to YYYY-MM-DD if possible.
   * @param {*} raw
   * @returns {string|null}
   */
  function normalizeDateString (raw) {
    if (!raw || typeof raw !== 'string') return null
    const m = raw.match(/(\d{4}-\d{2}-\d{2})/)
    return m ? m[1] : null
  }

  /**
   * Extract fallback metadata from ytInitialData when ytInitialPlayerResponse
   * is missing any of channel, views, or full description.
   * @param {Object|null} initialData
   * @returns {{ channel: string|null, views: string|null, description: string|null }}
   */
  function extractFromInitialData (initialData) {
    const out = { channel: null, views: null, description: null }
    if (!initialData || typeof initialData !== 'object') return out

    try {
      const contents =
        initialData.contents &&
        initialData.contents.twoColumnWatchNextResults &&
        initialData.contents.twoColumnWatchNextResults.results &&
        initialData.contents.twoColumnWatchNextResults.results.results &&
        initialData.contents.twoColumnWatchNextResults.results.results.contents

      if (!Array.isArray(contents)) return out

      for (const item of contents) {
        const primary = item && item.videoPrimaryInfoRenderer
        if (primary && !out.views) {
          const vc = primary.viewCount && primary.viewCount.videoViewCountRenderer
          const rawViews =
            (vc && vc.viewCount && vc.viewCount.simpleText) ||
            (vc && vc.originalViewCount) ||
            null
          if (rawViews) {
            const digits = String(rawViews).replace(/[^\d]/g, '')
            out.views = digits || String(rawViews).trim()
          }
        }

        const secondary = item && item.videoSecondaryInfoRenderer
        if (secondary) {
          if (!out.channel) {
            const runs =
              secondary.owner &&
              secondary.owner.videoOwnerRenderer &&
              secondary.owner.videoOwnerRenderer.title &&
              secondary.owner.videoOwnerRenderer.title.runs
            if (Array.isArray(runs) && runs[0] && runs[0].text) {
              out.channel = runs[0].text
            }
          }
          if (out.description === null) {
            if (secondary.attributedDescription && typeof secondary.attributedDescription.content === 'string') {
              out.description = secondary.attributedDescription.content
            } else if (secondary.description && Array.isArray(secondary.description.runs)) {
              out.description = secondary.description.runs.map(function (r) { return r.text || '' }).join('')
            }
          }
        }
      }
    } catch (_) {
      // Ignore unexpected ytInitialData shapes
    }

    return out
  }

  /**
   * Extract full YouTube video metadata from a watch page HTML response:
   * - published (YYYY-MM-DD)
   * - channel (author / channel name)
   * - views (numeric string, e.g. "10368")
   * - description (full untruncated description from videoDetails.shortDescription)
   *
   * Primary source: ytInitialPlayerResponse.videoDetails + microformat.playerMicroformatRenderer.
   * Fallbacks: ytInitialData + HTML meta/link tags.
   *
   * @param {string} html
   * @returns {{ published: string|null, channel: string|null, views: string|null, description: string|null }}
   */
  function extractYouTubeMetadataFromHtml (html) {
    const result = {
      published: null,
      channel: null,
      views: null,
      description: null
    }
    if (!html || typeof html !== 'string') return result

    const player = extractJsonObjectAfterMarker(html, /ytInitialPlayerResponse\s*=\s*\{/)
    if (player && typeof player === 'object') {
      const vd = player.videoDetails || {}
      const mf = (player.microformat && player.microformat.playerMicroformatRenderer) || {}

      result.published = normalizeDateString(mf.publishDate) || normalizeDateString(mf.uploadDate)
      result.channel = vd.author || mf.ownerChannelName || null

      const rawViews = vd.viewCount !== undefined && vd.viewCount !== null
        ? String(vd.viewCount)
        : (mf.viewCount !== undefined && mf.viewCount !== null ? String(mf.viewCount) : null)
      result.views = rawViews && rawViews.trim() !== '' ? rawViews.trim() : null

      if (typeof vd.shortDescription === 'string') {
        result.description = vd.shortDescription
      } else if (mf.description && typeof mf.description.simpleText === 'string') {
        result.description = mf.description.simpleText
      }
    }

    // Fallback to ytInitialData if any field is still missing
    if (!result.channel || !result.views || result.description === null) {
      const initialData = extractJsonObjectAfterMarker(html, /ytInitialData\s*=\s*\{/)
      const fb = extractFromInitialData(initialData)
      if (!result.channel && fb.channel) result.channel = fb.channel
      if (!result.views && fb.views) result.views = fb.views
      if (result.description === null && fb.description !== null) result.description = fb.description
    }

    // Regex / meta fallbacks
    if (!result.published) {
      result.published = extractPublishDateFromYouTubeHtml(html)
    }
    if (!result.channel) {
      const chMatch = html.match(/<link[^>]+itemprop=["']name["'][^>]+content=["']([^"']+)["']/i)
      if (chMatch && chMatch[1]) result.channel = chMatch[1]
    }

    return result
  }

  /**
   * Migrate a legacy v0.2.17 cache entry (string date) or normalize a v0.3.0 entry object.
   * Migrated legacy entries have `complete: false` so channel/views/description are enriched once.
   * @param {string|Object|null|undefined} entry
   * @returns {{ published: string|null, channel: string|null, views: string|null, description: string|null, complete: boolean }|null}
   */
  function normalizeYouTubeCacheEntry (entry) {
    if (typeof entry === 'string') {
      return {
        published: normalizeDateString(entry) || entry,
        channel: null,
        views: null,
        description: null,
        complete: false
      }
    }
    if (entry && typeof entry === 'object') {
      const hasRichFields = Boolean(entry.complete) ||
        ('channel' in entry && 'views' in entry && 'description' in entry &&
          (entry.channel !== null || entry.views !== null || entry.description !== null))
      return {
        published: entry.published || null,
        channel: entry.channel || null,
        views: entry.views !== undefined && entry.views !== null && entry.views !== '' ? String(entry.views) : null,
        description: typeof entry.description === 'string' ? entry.description : null,
        complete: hasRichFields
      }
    }
    return null
  }

  /**
   * Format items as RFC 4180 CSV.
   * - Normal mode: title,url
   * - YouTube mode: published,channel,views,title,url,description
   * @param {Array<Object>} items
   * @param {boolean} isYouTubeMode
   * @returns {string}
   */
  function formatCsv (items, isYouTubeMode) {
    const rows = []
    if (isYouTubeMode) {
      rows.push('published,channel,views,title,url,description')
      for (const item of items) {
        rows.push([
          escapeCsvField(item.published || ''),
          escapeCsvField(item.channel || ''),
          escapeCsvField(item.views || ''),
          escapeCsvField(item.title || ''),
          escapeCsvField(item.url || ''),
          escapeCsvField(item.description || '')
        ].join(','))
      }
    } else {
      rows.push('title,url')
      for (const item of items) {
        rows.push([
          escapeCsvField(item.title || ''),
          escapeCsvField(item.url || '')
        ].join(','))
      }
    }
    return rows.join('\r\n') + '\r\n'
  }

  /**
   * Format items as JSON array.
   * - YouTube mode: { title, url, published, channel, views, description } (null when unavailable)
   * - Normal mode: { title, url, published: null }
   * @param {Array<Object>} items
   * @param {boolean} isYouTubeMode
   * @returns {string}
   */
  function formatJson (items, isYouTubeMode) {
    const payload = items.map(function (item) {
      if (isYouTubeMode) {
        return {
          title: item.title || '',
          url: item.url || '',
          published: item.published || null,
          channel: item.channel || null,
          views: item.views || null,
          description: typeof item.description === 'string' && item.description !== '' ? item.description : null
        }
      }
      return {
        title: item.title || '',
        url: item.url || '',
        published: null
      }
    })
    return JSON.stringify(payload, null, 2) + '\n'
  }

  /**
   * Format items as Markdown.
   * - Normal mode: | Title | Link | table
   * - YouTube mode: structured sections preserving full multiline descriptions
   * @param {Array<Object>} items
   * @param {boolean} isYouTubeMode
   * @returns {string}
   */
  function formatMarkdown (items, isYouTubeMode) {
    const lines = []
    if (isYouTubeMode) {
      items.forEach(function (item, idx) {
        const title = String(item.title || '').replace(/\r?\n/g, ' ').trim()
        const pub = item.published || 'desconocida'
        const channel = item.channel || 'desconocida'
        const views = item.views || 'desconocida'
        const url = item.url || ''
        const desc = typeof item.description === 'string' && item.description.trim() !== ''
          ? item.description.trim()
          : '(sin descripción)'

        lines.push(`## ${idx + 1}. ${title}`)
        lines.push(`- **Publicado:** ${pub}`)
        lines.push(`- **Canal:** ${channel}`)
        lines.push(`- **Vistas:** ${views}`)
        lines.push(`- **Enlace:** <${url}>`)
        lines.push('')
        lines.push('### Descripción')
        lines.push('')
        lines.push(desc)
        lines.push('')
        lines.push('---')
        lines.push('')
      })
      return lines.join('\n')
    }

    lines.push('| Title | Link |')
    lines.push('| --- | --- |')
    for (const item of items) {
      const title = escapeMarkdownCell(item.title || '')
      const url = escapeMarkdownCell(item.url || '')
      lines.push(`| ${title} | <${url}> |`)
    }
    return lines.join('\n') + '\n'
  }

  /**
   * Format items as Netscape Bookmark HTML with full HTML escaping.
   * In YouTube mode, includes published, channel, views, and full description (via <DD>).
   * @param {Array<Object>} items
   * @param {{ headerText?: string, isYouTubeMode?: boolean }} [opts]
   * @returns {string}
   */
  function formatNetscapeHtml (items, opts) {
    const options = opts || {}
    const headerText = options.headerText || ''
    const isYouTubeMode = Boolean(options.isYouTubeMode)
    const indent = function (n) { return ' '.repeat(n) }

    let file = '<!DOCTYPE NETSCAPE-Bookmark-file-1>\n'
      + indent(4) + '<META HTTP-EQUIV="Content-Type" CONTENT="text/html; charset=UTF-8">\n'
      + indent(4) + '<TITLE>Export tabs URLs</TITLE>\n'
      + indent(4) + '<H1>Export tabs URLs</H1>\n'
      + indent(4) + '<DL><p>\n'

    let idt = 6
    if (headerText) {
      file += indent(6) + '<DT><H3>' + escapeHtml(headerText) + '</H3>\n'
      file += indent(6) + '<DL><p>\n'
      idt = 8
    }

    for (const item of items) {
      const safeUrl = escapeHtml(item.url || '')
      const safeTitle = escapeHtml(item.title || '')
      if (isYouTubeMode) {
        const safePub = escapeHtml(item.published || '')
        const safeChannel = escapeHtml(item.channel || '')
        const safeViews = escapeHtml(item.views || '')
        const safeDesc = escapeHtml(item.description || '')
        const parts = []
        if (safePub) parts.push('[' + safePub + ']')
        parts.push(safeTitle)
        if (safeChannel) parts.push('— ' + safeChannel)
        if (safeViews) parts.push('(' + safeViews + ' views)')

        file += indent(idt)
          + '<DT><A HREF="' + safeUrl + '"'
          + ' data-published="' + safePub + '"'
          + ' data-channel="' + safeChannel + '"'
          + ' data-views="' + safeViews + '">'
          + parts.join(' ')
          + '</A>\n'
        if (safeDesc) {
          file += indent(idt) + '<DD>' + safeDesc + '\n'
        }
      } else {
        file += indent(idt) + '<DT><A HREF="' + safeUrl + '">' + safeTitle + '</A>\n'
      }
    }

    if (headerText) {
      file += indent(6) + '</DL><p>\n'
    }

    file += indent(4) + '</DL><p>\n'
    return file
  }

  /**
   * Return local timestamp in ISO-like compact format: YYYYMMDDTHHMMSS.
   * @param {Date} [dateObj]
   * @returns {string}
   */
  function generateIsoLikeDateString (dateObj) {
    const d = dateObj instanceof Date ? dateObj : new Date()
    return d.getFullYear().toString()
      + (d.getMonth() + 1).toString().padStart(2, '0')
      + d.getDate().toString().padStart(2, '0')
      + 'T'
      + d.getHours().toString().padStart(2, '0')
      + d.getMinutes().toString().padStart(2, '0')
      + d.getSeconds().toString().padStart(2, '0')
  }

  /**
   * Escape a string for safe inclusion inside YAML double quotes.
   * Collapses CR/LF to spaces so single-line frontmatter properties never break Obsidian YAML.
   * @param {*} value
   * @returns {string}
   */
  function escapeYamlString (value) {
    return '"' + String(value ?? '')
      .replace(/\r?\n/g, ' ')
      .replace(/\\/g, '\\\\')
      .replace(/"/g, '\\"')
      .trim() + '"'
  }

  /**
   * Format numeric view count nicely (e.g. "10368" -> "10,368") if numeric.
   * @param {*} rawViews
   * @returns {string}
   */
  function formatViewCount (rawViews) {
    if (rawViews === undefined || rawViews === null || rawViews === '') return ''
    const str = String(rawViews).trim()
    if (/^\d+$/.test(str)) {
      return Number(str).toLocaleString('en-US')
    }
    return str
  }

  /**
   * Build an Obsidian-safe note filename: `YYYY-MM-DD - Sanitized Title.md`
   * (or `sin-fecha - Sanitized Title.md` if no publish date).
   * Strips YouTube's trailing " - YouTube" suffix and replaces forbidden macOS/Obsidian chars.
   * @param {{ title?: string, published?: string|null, videoId?: string }} video
   * @returns {string}
   */
  function buildObsidianFileName (video) {
    const pub = normalizeDateString(video && video.published) || 'sin-fecha'
    let title = String((video && video.title) || (video && video.videoId) || 'Sin titulo')
      .replace(/\s*-\s*YouTube\s*$/i, '')
      .replace(/[\\/:*?"<>|#^[\]\r\n]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()

    if (!title) title = (video && video.videoId) || 'Sin titulo'
    if (title.length > 140) title = title.slice(0, 140).trim()

    return pub + ' - ' + title + '.md'
  }

  /**
   * Return the effective description for a video: user-edited description if present,
   * otherwise the original captured description (or empty string).
   * @param {Object|null|undefined} video
   * @returns {string}
   */
  function effectiveDescription (video) {
    if (!video || typeof video !== 'object') return ''
    if (typeof video.editedDescription === 'string') return video.editedDescription
    if (typeof video.description === 'string') return video.description
    return ''
  }

  /**
   * Build the standard YouTube thumbnail URL (hqdefault.jpg exists for every video).
   * @param {string} videoId
   * @returns {string}
   */
  function youtubeThumbnailUrl (videoId) {
    return 'https://i.ytimg.com/vi/' + encodeURIComponent(videoId) + '/hqdefault.jpg'
  }

  /**
   * Build a clean single-line frontmatter summary bounded strictly to `maxLen` characters
   * (including the trailing `…` when truncated).
   * Prefers a sentence boundary in the last ~25% of the budget, otherwise falls back to
   * a word boundary so words are never split mid-word.
   * @param {string} text
   * @param {number} [maxLen=OBSIDIAN_DESCRIPTION_SUMMARY_LIMIT]
   * @returns {string}
   */
  function truncateSummary (text, maxLen) {
    const limit = typeof maxLen === 'number' && maxLen > 1 ? maxLen : OBSIDIAN_DESCRIPTION_SUMMARY_LIMIT
    const normalized = String(text ?? '').replace(/\s+/g, ' ').trim()
    if (normalized.length <= limit) return normalized

    // Reserve 1 char for the ellipsis so total length stays <= limit
    const budget = limit - 1
    let slice = normalized.slice(0, budget)

    // If the character right after `budget` isn't whitespace, step back to the last word boundary
    if (!/\s/.test(normalized.charAt(budget))) {
      const lastSpace = slice.lastIndexOf(' ')
      if (lastSpace > Math.floor(budget * 0.5)) {
        slice = slice.slice(0, lastSpace)
      }
    }

    // Prefer a clean sentence end (. ! ?) if one exists in the last ~25% of the budget
    const minSentenceIdx = Math.floor(budget * 0.75)
    let sentenceEnd = -1
    for (let i = slice.length - 1; i >= minSentenceIdx; i--) {
      const ch = slice[i]
      if ((ch === '.' || ch === '!' || ch === '?') && (i === slice.length - 1 || slice[i + 1] === ' ')) {
        sentenceEnd = i + 1
        break
      }
    }
    if (sentenceEnd !== -1) {
      return slice.slice(0, sentenceEnd).trim() + '…'
    }

    return slice.replace(/[\s,;:\-–—]+$/, '').trim() + '…'
  }

  /**
   * Render a YouTube video as an Obsidian Markdown note matching Jorge's Web Clipper schema:
   * - YAML frontmatter: title, tags (empty), rename_name, description, url, portada (if videoId), published, channel, views
   * - Body: # Title, ![miniatura](...) (if videoId), Canal / Publicado / Vistas / Enlace, and ## Descripción (FULL untruncated)
   * Uses `effectiveDescription(video)` so user edits take precedence over the original description.
   * @param {{ videoId?: string, title?: string, url?: string, published?: string|null, channel?: string|null, views?: string|null, description?: string|null, editedDescription?: string }} video
   * @returns {string}
   */
  function formatObsidianNote (video) {
    const title = String((video && video.title) || (video && video.videoId) || 'Sin título')
      .replace(/\s*-\s*YouTube\s*$/i, '')
      .replace(/\r?\n/g, ' ')
      .trim()
    const published = normalizeDateString(video && video.published) || ''
    const channel = String((video && video.channel) || '').trim()
    const views = formatViewCount(video && video.views)
    let resolvedId = (video && typeof video.videoId === 'string' && video.videoId.trim()) ? video.videoId.trim() : null
    if (!resolvedId && video && typeof video.url === 'string') {
      resolvedId = extractYouTubeVideoId(video.url)
      if (!resolvedId) {
        const m = video.url.match(/[?&]v=([a-zA-Z0-9_-]{11})/)
        if (m) resolvedId = m[1]
      }
    }
    const canonicalUrl = (video && video.url) ||
      (resolvedId ? 'https://www.youtube.com/watch?v=' + resolvedId : '')
    const thumbUrl = resolvedId ? youtubeThumbnailUrl(resolvedId) : ''
    const fullDescription = effectiveDescription(video).trim()
    const summaryDescription = truncateSummary(fullDescription, OBSIDIAN_DESCRIPTION_SUMMARY_LIMIT)

    const lines = [
      '---',
      'title: ' + escapeYamlString(title),
      'tags:',
      'rename_name:',
      'description: ' + escapeYamlString(summaryDescription),
      'url: ' + canonicalUrl
    ]
    if (thumbUrl) {
      lines.push('portada: ' + thumbUrl)
    }
    lines.push(
      'published: ' + (published || ''),
      'channel: ' + escapeYamlString(channel),
      'views: ' + escapeYamlString(views),
      '---',
      '# ' + title,
      ''
    )
    if (thumbUrl) {
      lines.push('![miniatura](' + thumbUrl + ')', '')
    }
    lines.push(
      '**Canal:** ' + (channel || 'desconocido'),
      '**Publicado:** ' + (published || 'desconocida'),
      '**Vistas:** ' + (views || 'desconocidas'),
      '**Enlace:** ' + canonicalUrl,
      '',
      '## Descripción',
      '',
      fullDescription || '(sin descripción)',
      ''
    )
    return lines.join('\n')
  }

  /**
   * Minimal pure-JS ZIP (STORE / uncompressed) archive builder for UTF-8 text files.
   * Used as a zero-dependency fallback when downloading notes as a .zip archive.
   * @param {Array<{ name: string, content: string }>} files
   * @returns {Uint8Array}
   */
  function buildStoreZip (files) {
    const encoder = typeof TextEncoder !== 'undefined'
      ? new TextEncoder()
      : {
          encode: function (s) {
            const utf8 = unescape(encodeURIComponent(s))
            const arr = new Uint8Array(utf8.length)
            for (let i = 0; i < utf8.length; i++) arr[i] = utf8.charCodeAt(i)
            return arr
          }
        }

    // Standard CRC-32 table
    const crcTable = new Uint32Array(256)
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) {
        c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
      }
      crcTable[n] = c >>> 0
    }
    function crc32 (bytes) {
      let c = 0xffffffff
      for (let i = 0; i < bytes.length; i++) {
        c = crcTable[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
      }
      return (c ^ 0xffffffff) >>> 0
    }

    const localParts = []
    const centralParts = []
    let offset = 0

    for (const file of files) {
      const nameBytes = encoder.encode(file.name)
      const dataBytes = encoder.encode(file.content)
      const crc = crc32(dataBytes)

      // Local file header (30 bytes + name)
      const lh = new Uint8Array(30 + nameBytes.length)
      const lv = new DataView(lh.buffer)
      lv.setUint32(0, 0x04034b50, true) // signature
      lv.setUint16(4, 20, true)         // version needed
      lv.setUint16(6, 0x0800, true)     // UTF-8 flag
      lv.setUint16(8, 0, true)          // compression: STORE
      lv.setUint16(10, 0, true)         // mod time
      lv.setUint16(12, 0, true)         // mod date
      lv.setUint32(14, crc, true)
      lv.setUint32(18, dataBytes.length, true)
      lv.setUint32(22, dataBytes.length, true)
      lv.setUint16(26, nameBytes.length, true)
      lv.setUint16(28, 0, true)
      lh.set(nameBytes, 30)

      // Central directory header (46 bytes + name)
      const ch = new Uint8Array(46 + nameBytes.length)
      const cv = new DataView(ch.buffer)
      cv.setUint32(0, 0x02014b50, true)
      cv.setUint16(4, 20, true)
      cv.setUint16(6, 20, true)
      cv.setUint16(8, 0x0800, true)
      cv.setUint16(10, 0, true)
      cv.setUint16(12, 0, true)
      cv.setUint16(14, 0, true)
      cv.setUint32(16, crc, true)
      cv.setUint32(20, dataBytes.length, true)
      cv.setUint32(24, dataBytes.length, true)
      cv.setUint16(28, nameBytes.length, true)
      cv.setUint16(30, 0, true)
      cv.setUint16(32, 0, true)
      cv.setUint16(34, 0, true)
      cv.setUint16(36, 0, true)
      cv.setUint32(38, 0, true)
      cv.setUint32(42, offset, true)
      ch.set(nameBytes, 46)

      localParts.push(lh, dataBytes)
      centralParts.push(ch)
      offset += lh.length + dataBytes.length
    }

    let centralSize = 0
    for (const c of centralParts) centralSize += c.length

    // End of central directory record (22 bytes)
    const eocd = new Uint8Array(22)
    const ev = new DataView(eocd.buffer)
    ev.setUint32(0, 0x06054b50, true)
    ev.setUint16(4, 0, true)
    ev.setUint16(6, 0, true)
    ev.setUint16(8, files.length, true)
    ev.setUint16(10, files.length, true)
    ev.setUint32(12, centralSize, true)
    ev.setUint32(16, offset, true)
    ev.setUint16(20, 0, true)

    const totalLen = offset + centralSize + eocd.length
    const out = new Uint8Array(totalLen)
    let pos = 0
    for (const p of localParts) { out.set(p, pos); pos += p.length }
    for (const c of centralParts) { out.set(c, pos); pos += c.length }
    out.set(eocd, pos)
    return out
  }

  /**
   * Determine whether a cached YouTube record has full metadata and is ready to export to Obsidian.
   * Requires:
   * - non-empty `title`
   * - non-empty `channel`
   * - at least `views` or `description` (allows videos whose genuine description is empty,
   *   while excluding partial v0.2.17 date-only / date+title records).
   * @param {Object|null|undefined} record
   * @returns {boolean}
   */
  function isBlackboxReady (record) {
    if (!record || typeof record !== 'object') return false
    const hasTitle = typeof record.title === 'string' && record.title.trim() !== ''
    const hasChannel = typeof record.channel === 'string' && record.channel.trim() !== ''
    const hasDesc = typeof record.description === 'string' && record.description.trim() !== ''
    const hasViews = record.views !== undefined && record.views !== null && String(record.views).trim() !== ''
    return Boolean(record.complete && hasTitle && hasChannel && (hasDesc || hasViews))
  }

  /**
   * Build an `obsidian://new` URI that reads note content from the system clipboard
   * (`clipboard=true&silent=true`), avoiding URL length limits for 5,000+ char descriptions
   * and automatically creating the target folder (e.g. `Por-Ordenar/`) inside the vault.
   * @param {{ title?: string, published?: string|null, videoId?: string }} video
   * @param {{ vaultName?: string, folderName?: string }} [opts]
   * @returns {string}
   */
  function buildObsidianUri (video, opts) {
    const options = opts || {}
    const vaultName = String(options.vaultName || 'Main_Info').trim() || 'Main_Info'
    const folderName = String(options.folderName || 'Por-Ordenar').replace(/^\/+|\/+$/g, '').trim()
    const fileNameNoExt = buildObsidianFileName(video).replace(/\.md$/i, '')
    const filePath = folderName ? (folderName + '/' + fileNameNoExt) : fileNameNoExt

    return 'obsidian://new?vault=' + encodeURIComponent(vaultName)
      + '&file=' + encodeURIComponent(filePath)
      + '&clipboard=true&silent=true'
  }

  const api = {
    escapeHtml,
    escapeCsvField,
    escapeMarkdownCell,
    escapeYamlString,
    formatViewCount,
    extractYouTubeVideoId,
    extractJsonObjectAfterMarker,
    extractPublishDateFromYouTubeHtml,
    extractYouTubeMetadataFromHtml,
    normalizeYouTubeCacheEntry,
    isBlackboxReady,
    effectiveDescription,
    truncateSummary,
    youtubeThumbnailUrl,
    formatCsv,
    formatJson,
    formatMarkdown,
    formatNetscapeHtml,
    buildObsidianFileName,
    buildObsidianUri,
    formatObsidianNote,
    buildStoreZip,
    generateIsoLikeDateString
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api
  } else {
    root.ExportUtils = api
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
