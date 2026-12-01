'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { hasValidSession, isPasswordConfigured } = require('./_auth');

module.exports = function study(req, res) {
  res.setHeader('Cache-Control', 'private, no-store');
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.setHeader('Allow', 'GET, HEAD');
    res.statusCode = 405;
    res.end();
    return;
  }
  if (!isPasswordConfigured() || !hasValidSession(req)) {
    res.statusCode = 302;
    res.setHeader('Location', '/');
    res.end();
    return;
  }
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.end(req.method === 'HEAD' ? undefined : readFileSync(join(process.cwd(), 'study', 'index.html')));
};
