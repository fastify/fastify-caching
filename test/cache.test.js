'use strict'

const { test } = require('node:test')
const plugin = require('..')

const Fastify = require('fastify')
const { setTimeout: sleep } = require('node:timers/promises')

test('cache property gets added to instance', async (t) => {
  t.plan(2)

  const fastify = Fastify()
  await fastify.register(plugin)
  await fastify.ready()

  t.assert.ok(fastify.cache)
  t.assert.ok(fastify.cache.set)
})

test('cache is usable', async (t) => {
  t.plan(4)

  const fastify = Fastify()
  await fastify.register(async (instance) => {
    instance.addHook('onRequest', async function checkCachingRegistered () {
      t.assert.ifError(instance[Symbol.for('fastify-caching.registered')])
    })
  })
  await fastify.register(plugin)

  fastify.addHook('onRequest', async function checkCachingRegistered () {
    t.assert.strictEqual(this[Symbol.for('fastify-caching.registered')], true)
  })

  fastify.get('/one', (_req, reply) => {
    fastify.cache.set('one', { one: true }, 1000, (err) => {
      if (err) return reply.send(err)
      reply.redirect('/two')
    })
  })

  fastify.get('/two', (_req, reply) => {
    fastify.cache.get('one', (err, obj) => {
      t.assert.ifError(err)
      t.assert.strictEqual(obj.item, { one: true })
      reply.send()
    })
  })

  await fastify.ready()

  const response = await fastify.inject({
    method: 'GET',
    path: '/one'
  })

  if (
    response.statusCode > 300 &&
    response.statusCode < 400 &&
    response.headers.location
  ) {
    await fastify.inject({
      method: 'GET',
      path: response.headers.location
    })
  }
})

test('cache is usable with function as plugin default options input', async (t) => {
  t.plan(4)

  const fastify = Fastify()
  await fastify.register(async (instance) => {
    instance.addHook('onRequest', async function checkCachingNotRegistered () {
      t.assert.failure(instance[Symbol.for('fastify-caching.registered')])
    })
  })
  await fastify.register(plugin, () => () => {})

  fastify.addHook('onRequest', async function checkCachingRegistered () {
    t.assert.strictEqual(this[Symbol.for('fastify-caching.registered')], true)
  })

  fastify.get('/one', (_req, reply) => {
    fastify.cache.set('one', { one: true }, 1000, (err) => {
      if (err) return reply.send(err)
      reply.redirect('/two')
    })
  })

  fastify.get('/two', (_req, reply) => {
    fastify.cache.get('one', (err, obj) => {
      t.assert.ifError(err)
      t.assert.strictEqual(obj.item, { one: true })

      reply.send()
    })
  })

  await fastify.ready()

  const response = await fastify.inject({
    method: 'GET',
    path: '/one'
  })

  if (
    response.statusCode > 300 &&
    response.statusCode < 400 &&
    response.headers.location
  ) {
    await fastify.inject({
      method: 'GET',
      path: response.headers.location
    })
  }
})

test('getting cache item with error returns error', async (t) => {
  t.plan(1)

  const mockCache = {
    get: (_info, callback) => callback(new Error('cache.get always errors')),
    set: (_key, _value, _ttl, callback) => callback()
  }

  const fastify = Fastify()
  await fastify.register(plugin, { cache: mockCache })

  fastify.get('/one', (_req, reply) => {
    fastify.cache.set('one', { one: true }, 1000, (err) => {
      if (err) return reply.send(err)
      return reply.etag('123456').send({ hello: 'world' })
    })
  })

  fastify.get('/two', () => {
    fastify.cache.get('one', (err, obj) => {
      t.assert.failure(err)
      t.assert.failure(obj)
    })
  })

  await fastify.ready()

  await fastify.inject({
    method: 'GET',
    path: '/one'
  })

  const response = await fastify.inject({
    method: 'GET',
    path: '/two',
    headers: {
      'if-none-match': '123456'
    }
  })
  t.assert.strictEqual(response.statusCode, 500)
})

test('etags get stored in cache', async (t) => {
  t.plan(1)

  const fastify = Fastify()
  await fastify.register(plugin)

  fastify.get('/one', (_req, reply) => {
    reply.etag('123456').send({ hello: 'world' })
  })

  await fastify.ready()

  await fastify.inject({
    method: 'GET',
    path: '/one'
  })

  const response = await fastify.inject({
    method: 'GET',
    path: '/one',
    headers: {
      'if-none-match': '123456'
    }
  })
  t.assert.strictEqual(response.statusCode, 304)
})

test('etag cache life is customizable', async (t) => {
  t.plan(4)

  const fastify = Fastify()
  await fastify.register(plugin)

  fastify.get('/one', function (_req, reply) {
    reply
      // We set a cache lifetime of 50 milliseconds
      .etag('123456', 50)
      .send({ hello: 'world' })
  })

  fastify.ready((err) => {
    t.assert.ifError(err)

    fastify.inject(
      {
        method: 'GET',
        path: '/one'
      },
      (err, _response) => {
        t.assert.ifError(err)

        // We wait 70 milliseconds that the cache expires
        setTimeout(() => {
          fastify.inject(
            {
              method: 'GET',
              path: '/one',
              headers: {
                'if-none-match': '123456'
              }
            },
            (err, response) => {
              t.assert.ifError(err)
              t.assert.strictEqual(response.statusCode, 200)
            }
          )
        }, 70)
      }
    )
  })
  await sleep(100)
})

test('returns response payload', async (t) => {
  t.plan(1)

  const fastify = Fastify()
  await fastify.register(plugin)

  fastify.get('/one', (_req, reply) => {
    reply.etag('123456', 300).send({ hello: 'world' })
  })

  await fastify.ready()

  await fastify.inject({
    method: 'GET',
    path: '/one'
  })

  const response = await fastify.inject({
    method: 'GET',
    path: '/one'
  })

  t.assert.deepStrictEqual(JSON.parse(response.payload), { hello: 'world' })
})

test('etag cache is scoped to the request url', async (t) => {
  t.plan(4)

  const fastify = Fastify()
  await fastify.register(plugin)

  let ranA = 0
  let ranB = 0
  fastify.get('/a', (_req, reply) => {
    ranA++
    reply.etag('"v1"').send({ page: 'a' })
  })
  fastify.get('/b', (_req, reply) => {
    ranB++
    reply.etag('"v1"').send({ page: 'b' })
  })

  await fastify.ready()

  // Prime the cache through /a only
  await fastify.inject({ method: 'GET', path: '/a' })
  ranA = 0
  ranB = 0

  // The tag stored by /a must not match /b, even though both use the same value
  const other = await fastify.inject({
    method: 'GET',
    path: '/b',
    headers: { 'if-none-match': '"v1"' }
  })
  t.assert.strictEqual(other.statusCode, 200)
  t.assert.strictEqual(ranB, 1)

  // The tag still matches the URL it was issued for
  const same = await fastify.inject({
    method: 'GET',
    path: '/a',
    headers: { 'if-none-match': '"v1"' }
  })
  t.assert.strictEqual(same.statusCode, 304)
  t.assert.strictEqual(ranA, 0)
})

test('non-GET/HEAD requests with a matching tag answer 412', async (t) => {
  t.plan(4)

  const fastify = Fastify()
  await fastify.register(plugin)

  let ran = 0
  fastify.get('/resource', (_req, reply) => {
    ran++
    reply.etag('"v1"').send({ hello: 'world' })
  })
  fastify.post('/resource', (_req, reply) => {
    ran++
    reply.send({ posted: true })
  })

  await fastify.ready()

  // Prime the cache
  await fastify.inject({ method: 'GET', path: '/resource' })
  ran = 0

  // The tag matches the current representation of the URL, so the
  // If-None-Match condition is false and POST must not run (RFC 9110, 13.1.2)
  const post = await fastify.inject({
    method: 'POST',
    path: '/resource',
    headers: { 'if-none-match': '"v1"' },
    payload: {}
  })
  t.assert.strictEqual(post.statusCode, 412)
  t.assert.strictEqual(ran, 0)

  // A tag that was never issued for the URL lets the handler run
  const other = await fastify.inject({
    method: 'POST',
    path: '/resource',
    headers: { 'if-none-match': '"v2"' },
    payload: {}
  })
  t.assert.strictEqual(other.statusCode, 200)
  t.assert.strictEqual(ran, 1)
})

test('HEAD requests with a matching tag answer 304', async (t) => {
  t.plan(1)

  const fastify = Fastify()
  await fastify.register(plugin)

  fastify.get('/one', (_req, reply) => {
    reply.etag('123456').send({ hello: 'world' })
  })

  await fastify.ready()

  await fastify.inject({ method: 'GET', path: '/one' })

  const response = await fastify.inject({
    method: 'HEAD',
    path: '/one',
    headers: { 'if-none-match': '123456' }
  })
  t.assert.strictEqual(response.statusCode, 304)
})

test('if-none-match with multiple tags matches any of them', async (t) => {
  t.plan(3)

  const fastify = Fastify()
  await fastify.register(plugin)

  fastify.get('/one', (_req, reply) => {
    reply.etag('"current"').send({ hello: 'world' })
  })

  await fastify.ready()

  await fastify.inject({ method: 'GET', path: '/one' })

  const matching = await fastify.inject({
    method: 'GET',
    path: '/one',
    headers: { 'if-none-match': '"stale", "current"' }
  })
  t.assert.strictEqual(matching.statusCode, 304)

  const notMatching = await fastify.inject({
    method: 'GET',
    path: '/one',
    headers: { 'if-none-match': '"stale", "older"' }
  })
  t.assert.strictEqual(notMatching.statusCode, 200)

  // A comma inside a quoted tag does not split the list
  const quoted = await fastify.inject({
    method: 'GET',
    path: '/one',
    headers: { 'if-none-match': '"stale, indeed", "current"' }
  })
  t.assert.strictEqual(quoted.statusCode, 304)
})

test('long if-none-match tag lists do not overflow the call stack', async (t) => {
  t.plan(2)

  const fastify = Fastify()
  await fastify.register(plugin)

  let ran = 0
  fastify.get('/one', (_req, reply) => {
    ran++
    reply.etag('"current"').send({ hello: 'world' })
  })

  await fastify.ready()

  await fastify.inject({ method: 'GET', path: '/one' })
  ran = 0

  const response = await fastify.inject({
    method: 'GET',
    path: '/one',
    headers: { 'if-none-match': Array.from({ length: 4000 }, () => '""').join(',') }
  })
  t.assert.strictEqual(response.statusCode, 200)
  t.assert.strictEqual(ran, 1)
})

test('weak tags match strongly, as if-none-match compares weakly', async (t) => {
  t.plan(2)

  const fastify = Fastify()
  await fastify.register(plugin)

  fastify.get('/strong', (_req, reply) => {
    reply.etag('"v1"').send({ hello: 'world' })
  })
  fastify.get('/weak', (_req, reply) => {
    reply.etag('W/"v2"').send({ hello: 'world' })
  })

  await fastify.ready()

  await fastify.inject({ method: 'GET', path: '/strong' })
  await fastify.inject({ method: 'GET', path: '/weak' })

  // The client sends the weak form of a tag stored in strong form
  const weakOnStrong = await fastify.inject({
    method: 'GET',
    path: '/strong',
    headers: { 'if-none-match': 'W/"v1"' }
  })
  t.assert.strictEqual(weakOnStrong.statusCode, 304)

  // The client sends the strong form of a tag stored in weak form
  const strongOnWeak = await fastify.inject({
    method: 'GET',
    path: '/weak',
    headers: { 'if-none-match': '"v2"' }
  })
  t.assert.strictEqual(strongOnWeak.statusCode, 304)
})
