'use strict';

/**
 * Extrai a URL assinada do 3MF das respostas da API Bambu/MakerWorld.
 * O endpoint /instance/{id}/f3mf devolve { name, url } no topo do JSON,
 * sem wrapper "data"; /iot-service/api/user/profile devolve "url" vazio
 * em alguns perfis. Nunca tratar "" como link válido.
 */
function extractDownloadUrl(data) {
  const payload = (data && data.data) || data || {};
  const candidates = [
    payload.url, payload.downloadUrl, payload.download_url, payload.downloadLink, payload.link,
    ...(payload.files || []).map(f => f && (f.url || f.downloadUrl || f.download_url || f.downloadLink))
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'string' && candidate.trim()) return candidate.trim();
  }
  return '';
}

module.exports = { extractDownloadUrl };
