'use strict';

const { hasValidSession, isPasswordConfigured } = require('./_auth');
const { verifyState } = require('../app');

const STORE_KEY = 'toeic650:study:v2';
const REPLACE_IF_CURRENT = `
local value = redis.call('GET', KEYS[1])
local version = 0
if value then
  version = cjson.decode(value).version
end
if version ~= tonumber(ARGV[1]) then
  return {0, value or ''}
end
redis.call('SET', KEYS[1], ARGV[2])
return {1}
`;

function send(res, status, data) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(data));
}

async function redis(url, token, command) {
  const response = await fetch(url, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(8000)
  });
  if (!response.ok) throw new Error('Redis request failed');
  const data = await response.json();
  if (data.error) throw new Error('Redis command failed');
  return data.result;
}

function parseSnapshot(value) {
  if (!value) return { version: 0, state: null };
  const snapshot = JSON.parse(value);
  if (!Number.isSafeInteger(snapshot.version) || snapshot.version < 1) throw new Error('Invalid snapshot version');
  return { version: snapshot.version, state: verifyState(snapshot.state) };
}

module.exports = async function progress(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!isPasswordConfigured() || !hasValidSession(req)) {
    send(res, 401, { error: 'Sign in to sync study progress.' });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'PUT') {
    res.setHeader('Allow', 'GET, PUT');
    send(res, 405, { error: 'Method not allowed.' });
    return;
  }

  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  if (!url || !token) {
    send(res, 503, { error: 'Study storage is not configured.' });
    return;
  }

  let update;
  if (req.method === 'PUT') {
    try {
      if (req.headers['content-type']?.split(';', 1)[0].trim() !== 'application/json') throw new Error('JSON required');
      const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
      if (!Number.isSafeInteger(body.version) || body.version < 0 ||
          body.version >= Number.MAX_SAFE_INTEGER) throw new Error('Invalid snapshot version');
      update = { version: body.version + 1, state: verifyState(body.state) };
    } catch {
      send(res, 400, { error: 'Invalid study record.' });
      return;
    }
  }

  try {
    if (req.method === 'GET') {
      send(res, 200, parseSnapshot(await redis(url, token, ['GET', STORE_KEY])));
      return;
    }
    const result = await redis(url, token,
      ['EVAL', REPLACE_IF_CURRENT, 1, STORE_KEY, String(update.version - 1), JSON.stringify(update)]);
    if (result[0] === 0) send(res, 409, parseSnapshot(result[1]));
    else if (result[0] === 1) send(res, 200, { version: update.version });
    else throw new Error('Unexpected storage response');
  } catch {
    send(res, 502, { error: 'Study storage is temporarily unavailable.' });
  }
};
