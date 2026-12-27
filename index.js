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

function etagCacheId (req, etag) {
  return JSON.stringify([req.protocol, req.host, req.url, String(etag)])
}

function cachingValidateByEtag (req, res, payload, next) {
  const etag = req.headers['if-none-match']
  if (!etag) return next(null, payload)
  // Validate the ETag after the route (including authentication hooks and
  // handler) has produced a successful response, so a cached ETag cannot
  // short-circuit before authorization or set stale route cache headers.
  if (res.statusCode < 200 || res.statusCode >= 300) {
    return next(null, payload)
  }
  this.cache.get({ id: etagCacheId(req, etag), segment: this.cacheSegment }, (err, cached) => {
    if (err) return next(err)
    if (cached?.item) {
      res.status(req.method === 'GET' || req.method === 'HEAD' ? 304 : 412)
      return next(null, '')
    }
    next(null, payload)
  })
}

function cachingStoreByEtag (req, res, payload, next) {
  const etag = res.getHeader('etag')
  if (!etag || !res._etagLife) return next()
  this.cache.set(
    { id: etagCacheId(req, etag), segment: this.cacheSegment },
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

  // Register validation before the privacy hook so a 304/412 status is already
  // set when the default Cache-Control header is applied.
  instance.addHook('onSend', cachingValidateByEtag)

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
  instance.addHook('onSend', cachingStoreByEtag)

  instance[Symbol.for('fastify-caching.registered')] = true
  next()
}

module.exports = fp(fastifyCaching, {
  fastify: '6.x',
  name: '@fastify/caching'
})
module.exports.default = fastifyCaching
module.exports.fastifyCaching = fastifyCaching

module.exports.privacy = {
  NOCACHE: 'no-cache',
  PUBLIC: 'public',
  PRIVATE: 'private'
}
