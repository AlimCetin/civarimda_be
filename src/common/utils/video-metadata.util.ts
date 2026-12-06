import * as fs from 'fs';

export const MAX_SHORT_VIDEO_SECONDS = 31; // 30 sn + 1 sn kodlayıcı toleransı

/**
 * Harici binary (ffprobe) gerektirmeden MP4/MOV/M4V dosyalarından `moov -> mvhd`
 * kutusunu okuyarak video süresini saniye cinsinden döner.
 * Dosyanın tamamını belleğe yüklemez; bozuk dosyalara karşı iterasyon sınırı vardır.
 */
export function extractMp4DurationSeconds(filePath: string): number | null {
  let fd: number | null = null;
  try {
    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    if (fileSize < 16) return null;

    fd = fs.openSync(filePath, 'r');

    const findBox = (
      startOffset: number,
      endOffset: number,
      targetType: string,
    ): { dataStart: number; boxEnd: number } | null => {
      let offset = startOffset;
      const headerBuf = Buffer.alloc(16);
      let iterations = 0;

      while (offset + 8 <= endOffset && iterations < 512) {
        iterations++;
        const bytesRead = fs.readSync(fd!, headerBuf, 0, Math.min(16, endOffset - offset), offset);
        if (bytesRead < 8) break;

        let boxSize = headerBuf.readUInt32BE(0);
        const boxType = headerBuf.toString('ascii', 4, 8);
        let headerSize = 8;

        if (boxSize === 1) {
          if (bytesRead < 16) break;
          const bigSize = headerBuf.readBigUInt64BE(8);
          if (bigSize > BigInt(Number.MAX_SAFE_INTEGER)) break;
          boxSize = Number(bigSize);
          headerSize = 16;
        } else if (boxSize === 0) {
          boxSize = endOffset - offset;
        }

        if (boxSize < headerSize || offset + boxSize > endOffset) {
          break;
        }

        if (boxType === targetType) {
          return {
            dataStart: offset + headerSize,
            boxEnd: offset + boxSize,
          };
        }

        offset += boxSize;
      }

      return null;
    };

    const moov = findBox(0, fileSize, 'moov');
    if (!moov) return null;

    const mvhd = findBox(moov.dataStart, moov.boxEnd, 'mvhd');
    if (!mvhd) return null;

    const mvhdLen = Math.min(36, mvhd.boxEnd - mvhd.dataStart);
    if (mvhdLen < 20) return null;

    const buf = Buffer.alloc(mvhdLen);
    fs.readSync(fd, buf, 0, mvhdLen, mvhd.dataStart);

    const version = buf.readUInt8(0);
    if (version === 0 && mvhdLen >= 20) {
      const timescale = buf.readUInt32BE(12);
      const duration = buf.readUInt32BE(16);
      if (timescale === 0) return null;
      return duration / timescale;
    }

    if (version === 1 && mvhdLen >= 32) {
      const timescale = buf.readUInt32BE(20);
      const duration = Number(buf.readBigUInt64BE(24));
      if (timescale === 0) return null;
      return duration / timescale;
    }

    return null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
  }
}
