const { loadEnvFile } = require('../src/config/env');
const { createRequestHandler } = require('../src/server');

loadEnvFile();
const handler = createRequestHandler();

module.exports = (req, res) => handler(req, res);
