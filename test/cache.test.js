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

test('a cached etag only matches the URL that stored it', async (t) => {
  const fastify = Fastify()
  t.after(() => fastify.close())
  await fastify.register(plugin)

  fastify.get('/pages/:id', (req, reply) => {
    const { id } = req.params
    const view = req.query.view || 'default'
    reply.etag(`"${id}-${view}"`).send({ id, view })
  })
  fastify.post('/pages/2', () => ({ posted: true }))

  const first = await fastify.inject('/pages/1')
  t.assert.strictEqual(first.statusCode, 200)
  const headers = { 'if-none-match': first.headers.etag }

  const otherPage = await fastify.inject({ url: '/pages/2', headers })
  t.assert.strictEqual(otherPage.statusCode, 200)
  t.assert.deepStrictEqual(otherPage.json(), { id: '2', view: 'default' })

  const otherView = await fastify.inject({ url: '/pages/1?view=full', headers })
  t.assert.strictEqual(otherView.statusCode, 200)
  t.assert.deepStrictEqual(otherView.json(), { id: '1', view: 'full' })

  const post = await fastify.inject({ method: 'POST', url: '/pages/2', headers })
  t.assert.strictEqual(post.statusCode, 200)
  t.assert.deepStrictEqual(post.json(), { posted: true })
})

test('a cached etag does not match the same path on another host', async (t) => {
  const fastify = Fastify()
  t.after(() => fastify.close())
  await fastify.register(plugin)

  fastify.get('/', { constraints: { host: 'one.example' } }, (_req, reply) => {
    reply.etag('"one"').send({ host: 'one' })
  })
  fastify.get('/', { constraints: { host: 'two.example' } }, (_req, reply) => {
    reply.etag('"two"').send({ host: 'two' })
  })

  const first = await fastify.inject({ url: '/', headers: { host: 'one.example' } })
  t.assert.strictEqual(first.statusCode, 200)

  const response = await fastify.inject({
    url: '/',
    headers: { host: 'two.example', 'if-none-match': first.headers.etag }
  })
  t.assert.strictEqual(response.statusCode, 200)
  t.assert.deepStrictEqual(response.json(), { host: 'two' })
})

test('a same-URL etag match returns 304 for GET and HEAD and 412 for POST', async (t) => {
  const fastify = Fastify()
  t.after(() => fastify.close())
  await fastify.register(plugin)

  fastify.get('/page', (_req, reply) => reply.etag('"v1"').send({ page: 1 }))
  const post = t.mock.fn(() => ({ posted: true }))
  fastify.post('/page', post)

  const first = await fastify.inject('/page')
  t.assert.strictEqual(first.statusCode, 200)
  const headers = { 'if-none-match': first.headers.etag }

  const get = await fastify.inject({ url: '/page', headers })
  t.assert.strictEqual(get.statusCode, 304)

  const head = await fastify.inject({ method: 'HEAD', url: '/page', headers })
  t.assert.strictEqual(head.statusCode, 304)

  const blocked = await fastify.inject({ method: 'POST', url: '/page', headers })
  t.assert.strictEqual(blocked.statusCode, 412)
  t.assert.strictEqual(post.mock.callCount(), 1)

  const allowed = await fastify.inject({
    method: 'POST',
    url: '/page',
    headers: { 'if-none-match': '"other"' }
  })
  t.assert.strictEqual(allowed.statusCode, 200)
  t.assert.strictEqual(post.mock.callCount(), 2)
})

test('a cached etag does not bypass preHandler auth or route cache headers', async (t) => {
  const fastify = Fastify()
  t.after(() => fastify.close())
  await fastify.register(plugin, { privacy: plugin.privacy.PRIVATE, expiresIn: 300 })

  let handlerCalls = 0
  fastify.get('/private', {
    preHandler: async (request, reply) => {
      if (request.headers.cookie !== 'session=alice') {
        reply.code(401).send({ error: 'unauthorized' })
      }
    }
  }, (_request, reply) => {
    handlerCalls++
    reply.header('cache-control', 'no-store')
    reply.header('vary', 'authorization')
    return reply.etag('"secret-v1"').send({ secret: true })
  })

  const first = await fastify.inject({ url: '/private', headers: { cookie: 'session=alice' } })
  t.assert.strictEqual(first.statusCode, 200)
  const etag = first.headers.etag
  t.assert.strictEqual(handlerCalls, 1)

  const unauth = await fastify.inject({ url: '/private', headers: { 'if-none-match': etag } })
  t.assert.strictEqual(unauth.statusCode, 401)
  t.assert.strictEqual(handlerCalls, 1)

  const cached = await fastify.inject({ url: '/private', headers: { cookie: 'session=alice', 'if-none-match': etag } })
  t.assert.strictEqual(cached.statusCode, 304)
  t.assert.strictEqual(cached.headers['cache-control'], 'no-store')
  t.assert.strictEqual(cached.headers.vary, 'authorization')
  t.assert.strictEqual(handlerCalls, 2)
})

test('returns an error when the etag cache lookup fails during validation', async (t) => {
  const fastify = Fastify()
  t.after(() => fastify.close())
  const mockCache = {
    get: (_info, callback) => callback(new Error('cache.get always errors')),
    set: (_key, _value, _ttl, callback) => callback()
  }
  await fastify.register(plugin, { cache: mockCache })

  fastify.get('/page', (_req, reply) => {
    reply.etag('"v1"').send({ ok: true })
  })

  const response = await fastify.inject({
    url: '/page',
    headers: { 'if-none-match': '"v1"' }
  })
  t.assert.strictEqual(response.statusCode, 500)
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
