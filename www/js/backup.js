import { APP_NAME, DB_NAME, STORE } from './config.js';
import { loadPhotos } from './storage.js';

const LAST_BACKUP_KEY = 'vistoria-fg-last-photo-backup-v1';

export function getLastBackup() {
  try {
    const value = localStorage.getItem(LAST_BACKUP_KEY);
    return value ? JSON.parse(value) : null;
  } catch {
    return null;
  }
}

export async function requestPersistentStorage() {
  try {
    if (navigator.storage?.persist) {
      return await navigator.storage.persist();
    }
  } catch (error) {
    console.warn('Não foi possível solicitar armazenamento persistente:', error);
  }
  return false;
}

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  const dosTime = (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2);
  const dosDate = ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { dosTime, dosDate };
}

function safeName(value) {
  return String(value || 'Sem_identificacao')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 45) || 'Sem_identificacao';
}

function makeLocalHeader(nameBytes, crc, size, dateTime) {
  const header = new Uint8Array(30 + nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true); // UTF-8
  view.setUint16(8, 0, true); // ZIP Store: mantém os JPEGs sem recompressão
  view.setUint16(10, dateTime.dosTime, true);
  view.setUint16(12, dateTime.dosDate, true);
  view.setUint32(14, crc, true);
  view.setUint32(18, size, true);
  view.setUint32(22, size, true);
  view.setUint16(26, nameBytes.length, true);
  view.setUint16(28, 0, true);
  header.set(nameBytes, 30);
  return header;
}

function makeCentralHeader(nameBytes, crc, size, dateTime, offset) {
  const header = new Uint8Array(46 + nameBytes.length);
  const view = new DataView(header.buffer);
  view.setUint32(0, 0x02014b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 20, true);
  view.setUint16(8, 0x0800, true);
  view.setUint16(10, 0, true);
  view.setUint16(12, dateTime.dosTime, true);
  view.setUint16(14, dateTime.dosDate, true);
  view.setUint32(16, crc, true);
  view.setUint32(20, size, true);
  view.setUint32(24, size, true);
  view.setUint16(28, nameBytes.length, true);
  view.setUint16(30, 0, true);
  view.setUint16(32, 0, true);
  view.setUint16(34, 0, true);
  view.setUint16(36, 0, true);
  view.setUint32(38, 0, true);
  view.setUint32(42, offset, true);
  header.set(nameBytes, 46);
  return header;
}

async function createZip(files) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const file of files) {
    const data = new Uint8Array(await file.blob.arrayBuffer());
    const nameBytes = encoder.encode(file.name);
    const crc = crc32(data);
    const dateTime = dosDateTime(file.date);

    const localHeader = makeLocalHeader(nameBytes, crc, data.length, dateTime);
    localParts.push(localHeader, data);
    centralParts.push(makeCentralHeader(nameBytes, crc, data.length, dateTime, offset));
    offset += localHeader.length + data.length;
  }

  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const view = new DataView(end.buffer);
  view.setUint32(0, 0x06054b50, true);
  view.setUint16(4, 0, true);
  view.setUint16(6, 0, true);
  view.setUint16(8, files.length, true);
  view.setUint16(10, files.length, true);
  view.setUint32(12, centralSize, true);
  view.setUint32(16, offset, true);
  view.setUint16(20, 0, true);

  return new Blob([...localParts, ...centralParts, end], { type: 'application/zip' });
}

export async function exportBackup() {
  try {
    const photos = await loadPhotos();
    if (!photos.length) {
      alert('Não há fotos salvas para fazer backup.');
      return;
    }

    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const files = photos
      .filter(photo => photo.blob instanceof Blob)
      .map((photo, index) => {
        const date = photo.createdAt ? new Date(photo.createdAt) : now;
        const dateLabel = Number.isNaN(date.getTime())
          ? String(index + 1).padStart(3, '0')
          : date.toISOString().replace(/[:.]/g, '-');
        const name = [
          String(index + 1).padStart(3, '0'),
          safeName(photo.floor),
          safeName(photo.env),
          dateLabel
        ].join('_') + '.jpg';
        return { name, blob: photo.blob, date };
      });

    if (!files.length) {
      alert('Não foram encontradas imagens válidas para o backup.');
      return;
    }

    const zipBlob = await createZip(files);
    const url = URL.createObjectURL(zipBlob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'Backup_Fotos_Vistoria_' + stamp + '.zip';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);

    try {
      localStorage.setItem(LAST_BACKUP_KEY, JSON.stringify({
        at: now.toISOString(),
        count: files.length,
        filename: link.download
      }));
    } catch (error) {
      console.warn('Backup gerado, mas não foi possível registrar a data:', error);
    }

    alert('Backup concluído! ' + files.length + ' foto(s) foram salvas em um arquivo ZIP. O arquivo contém somente as imagens JPG, sem JSON.');
  } catch (error) {
    console.error('Erro ao gerar backup das fotos:', error);
    alert('Não foi possível gerar o backup das fotos. Verifique o armazenamento do navegador e tente novamente.');
  }
}
