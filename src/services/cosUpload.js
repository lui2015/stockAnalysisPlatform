'use strict';

const path = require('path');
const { execFileSync } = require('child_process');

const COS_PYTHON = process.env.COS_PYTHON || '/opt/experience/backend/.venv/bin/python';
const COS_HELPER = process.env.COS_UPLOAD_HELPER || path.join(__dirname, '..', '..', 'scripts', 'cos_upload.py');

function uploadToCos(key, data) {
  if (process.env.COS_ENABLED === 'false') return null;
  try {
    const out = execFileSync(COS_PYTHON, [COS_HELPER, key], {
      input: data,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    });
    const result = JSON.parse(out);
    if (!result.ok) throw new Error(result.error || 'COS upload failed');
    return result.url;
  } catch (e) {
    console.error('COS upload failed, fallback to local:', e.message);
    return null;
  }
}

module.exports = { uploadToCos };
