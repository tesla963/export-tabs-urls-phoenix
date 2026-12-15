/**
 * Pure helper utilities for Export Tabs URLs Phoenix:
 * - HTML / CSV (RFC 4180) / Markdown escaping
 * - YouTube video URL detection and publish-date extraction
 * - Export format generators (CSV, JSON, Markdown, Netscape HTML)
 * - ISO-like local timestamp for default filenames
 *
 * Works in browser extension pages (globals on window/globalThis) and in Node.js (module.exports)
 * so formatters can be tested directly with `node`.
 */
(function (root) {
  'use strict'

  const YT_VIDEO_ID_RE = /^[a-zA-Z0-9_-]{11}$/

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
   * doubling internal double quotes.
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
   * Format items as RFC 4180 CSV.
   * - Normal mode: title,url
   * - YouTube mode: published,title,url (empty string if publish date unavailable)
   * @param {Array<{title: string, url: string, published?: string|null}>} items
   * @param {boolean} isYouTubeMode
   * @returns {string}
   */
  function formatCsv (items, isYouTubeMode) {
    const rows = []
    if (isYouTubeMode) {
      rows.push('published,title,url')
      for (const item of items) {
        rows.push([
          escapeCsvField(item.published || ''),
          escapeCsvField(item.title || ''),
          escapeCsvField(item.url || '')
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
   * Format items as JSON array of { title, url, published }.
   * Consistent schema in both modes:
   * - YouTube mode: `published` is "YYYY-MM-DD" or null if unavailable.
   * - Normal mode: `published` is null.
   * @param {Array<{title: string, url: string, published?: string|null}>} items
   * @param {boolean} isYouTubeMode
   * @returns {string}
   */
  function formatJson (items, isYouTubeMode) {
    const payload = items.map(function (item) {
      return {
        title: item.title || '',
        url: item.url || '',
        published: isYouTubeMode ? (item.published || null) : null
      }
    })
    return JSON.stringify(payload, null, 2) + '\n'
  }

  /**
   * Format items as a Markdown table.
   * - YouTube mode: | Published | Title | Link |
   * - Normal mode: | Title | Link |
   * @param {Array<{title: string, url: string, published?: string|null}>} items
   * @param {boolean} isYouTubeMode
   * @returns {string}
   */
  function formatMarkdown (items, isYouTubeMode) {
    const lines = []
    if (isYouTubeMode) {
      lines.push('| Published | Title | Link |')
      lines.push('| --- | --- | --- |')
      for (const item of items) {
        const pub = escapeMarkdownCell(item.published || '')
        const title = escapeMarkdownCell(item.title || '')
        const url = escapeMarkdownCell(item.url || '')
        lines.push(`| ${pub} | ${title} | <${url}> |`)
      }
    } else {
      lines.push('| Title | Link |')
      lines.push('| --- | --- |')
      for (const item of items) {
        const title = escapeMarkdownCell(item.title || '')
        const url = escapeMarkdownCell(item.url || '')
        lines.push(`| ${title} | <${url}> |`)
      }
    }
    return lines.join('\n') + '\n'
  }

  /**
   * Format items as Netscape Bookmark HTML with full HTML escaping.
   * In YouTube mode, includes publish date in data-published attribute and anchor text prefix.
   * @param {Array<{title: string, url: string, published?: string|null}>} items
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
        const prefix = safePub ? '[' + safePub + '] ' : ''
        file += indent(idt) + '<DT><A HREF="' + safeUrl + '" data-published="' + safePub + '">' + prefix + safeTitle + '</A>\n'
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
   * Fixes the upstream 0-based getMonth() bug by adding 1.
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

  const api = {
    escapeHtml,
    escapeCsvField,
    escapeMarkdownCell,
    extractYouTubeVideoId,
    extractPublishDateFromYouTubeHtml,
    formatCsv,
    formatJson,
    formatMarkdown,
    formatNetscapeHtml,
    generateIsoLikeDateString
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api
  } else {
    root.ExportUtils = api
  }
})(typeof globalThis !== 'undefined' ? globalThis : this)
