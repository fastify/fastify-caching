'use strict'

/* eslint no-prototype-builtins: 0 */

const fp = require('fastify-plugin')
const { sync } = require('uid-safe')
const abstractCache = require('abstract-cache')

const defaultOptions = {
  expiresIn: undefined,
  serverExpiresIn: undefined,
  privacy: undefined,
  cache: undefined,
  cacheSegment: 'fastify-caching'
}

function cachingExpires (date) {
  if (!date) return this
  this.header('Expires', (Date.prototype.isPrototypeOf(date)) ? date.toUTCString() : date)
  return this
}

function etag (value, lifetime) {
  this.header('ETag', value || sync(18))
  this._etagLife = Number.isInteger(lifetime) ? lifetime : 3600000
  return this
}

// Entity tags are scoped to the effective request URI (RFC 9110, section 8.8.3):
// the same tag value sent by one URL must not match another URL, so the URL is
// part of the cache key.
function etagCacheId (url, etag) {
  return JSON.stringify([url, etag])
}

// Parses an If-None-Match header into its entity tags. Tags are weakly
// compared (RFC 9110, section 8.8.3.2), so a `W/` prefix is dropped. Commas
// inside a quoted opaque string do not start a new tag.
function parseEtagHeader (header) {
  const tags = []
  let current = ''
  let inQuotes = false
  for (const char of header) {
    if (char === '"') inQuotes = !inQuotes
    if (char === ',' && !inQuotes) {
      tags.push(current)
      current = ''
    } else {
      current += char
    }
  }
  tags.push(current)
  return tags
    .map((tag) => tag.trim().replace(/^W\//, ''))
    .filter((tag) => tag.length > 0)
}

function cachingLoadByEtag (req, res, next) {
  if (!req.headers['if-none-match']) return next()
  const tags = parseEtagHeader(req.headers['if-none-match'])
  const getCachedTag = (tag) => new Promise((resolve, reject) => {
    this.cache.get({ id: etagCacheId(req.url, tag), segment: this.cacheSegment }, (err, cached) => {
      if (err) return reject(err)
      resolve(cached)
    })
  })
  const checkTags = async () => {
    for (const tag of tags) {
      const cached = await getCachedTag(tag)
      if (cached?.item) {
        // The condition is false, so GET and HEAD requests are answered
        // with 304 and every other method with 412 (RFC 9110, section 13.1.2)
        const statusCode = (req.method === 'GET' || req.method === 'HEAD') ? 304 : 412
        return res.status(statusCode).send()
      }
    }
    next()
  }
  checkTags().catch(next)
}

function cachingStoreByEtag (req, res, payload, next) {
  const etag = res.getHeader('etag')
  if (!etag || !res._etagLife) return next()
  this.cache.set(
    { id: etagCacheId(req.url, String(etag).replace(/^W\//, '')), segment: this.cacheSegment },
    true,
    res._etagLife,
    (err) => next(err, payload)
  )
}

function fastifyCaching (instance, options, next) {
  let _options
  if (Function.prototype.isPrototypeOf(options)) {
    _options = Object.assign({}, defaultOptions)
  } else {
    _options = Object.assign({}, defaultOptions, options)
  }

  if (!_options.cache) _options.cache = abstractCache()

  if (_options.privacy) {
    // https://datatracker.ietf.org/doc/html/rfc2616#section-14.9.4
    let value = _options.privacy
    if (_options.privacy.toLowerCase() !== 'no-cache' && _options.expiresIn) {
      value = `${_options.privacy}, max-age=${_options.expiresIn}`
    }

    if (_options.privacy !== undefined && _options.privacy.toLowerCase() === 'public' && _options.serverExpiresIn) {
      value += `, s-maxage=${_options.serverExpiresIn}`
    }

    instance.addHook('onSend', function cachingSetCacheControlHeader (_req, reply, _payload, next) {
      if (!reply.hasHeader('Cache-control')) {
        // Only apply the caching value to successful (2xx) and 304 Not Modified responses.
        // Error responses must not be cached, otherwise browsers may serve
        // a stale 4xx/5xx for the duration of max-age.
        if ((reply.statusCode >= 200 && reply.statusCode < 300) || reply.statusCode === 304) {
          reply.header('Cache-control', value)
        } else {
          reply.header('Cache-control', 'no-store')
        }
      }
      next()
    })
  }

  instance.decorate('cache', _options.cache)
  instance.decorate('cacheSegment', _options.cacheSegment)
  instance.decorate('etagMaxLife', _options.etagMaxLife)
  instance.decorateReply('etag', etag)
  instance.decorateReply('expires', cachingExpires)
  instance.addHook('onRequest', cachingLoadByEtag)
  instance.addHook('onSend', cachingStoreByEtag)

  instance[Symbol.for('fastify-caching.registered')] = true
  next()
}

module.exports = fp(fastifyCaching, {
  fastify: '5.x',
  name: '@fastify/caching'
})
module.exports.default = fastifyCaching
module.exports.fastifyCaching = fastifyCaching

module.exports.privacy = {
  NOCACHE: 'no-cache',
  PUBLIC: 'public',
  PRIVATE: 'private'
}
