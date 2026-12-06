import { Controller, Get, Param, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Response } from 'express';
import { ReferralsService } from './referrals.service';

function escapeHtml(str: string): string {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * `/api` öneki dışında kök domainden (`https://civarimda.com.tr`) hizmet veren QR yönlendirme ve Deep Link doğrulama uçları.
 */
@Controller()
export class ReferralPublicController {
  constructor(
    private readonly referralsService: ReferralsService,
    private readonly configService: ConfigService,
  ) {}

  @Get('r/:code/poster')
  async getPublicPoster(@Param('code') code: string, @Res() res: Response) {
    try {
      const html = await this.referralsService.buildPrintablePosterHtml(code);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(html);
    } catch {
      res.status(404).send('QR afişi bulunamadı.');
    }
  }

  @Get('r/:code')
  async handleQrLanding(@Param('code') code: string, @Res() res: Response) {
    const scanData = await this.referralsService.handlePublicScan(code);
    if (!scanData) {
      res.status(404).setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(
        '<!doctype html><html lang="tr"><body style="font-family:sans-serif;text-align:center;padding:48px"><h2>Geçersiz veya Pasif QR Kod</h2><p>Civarımda uygulamasını Google Play Store veya App Store üzerinden indirebilirsiniz.</p></body></html>',
      );
      return;
    }

    const { record, deepLink, playStoreWithReferrer, appStoreUrl } = scanData;
    const safeBiz = escapeHtml(record.businessName);
    const safeCity = escapeHtml(record.city);
    const safeCode = escapeHtml(record.code);
    const safeDeepLink = escapeHtml(deepLink);
    const safePlayStore = escapeHtml(playStoreWithReferrer);
    const safeAppStore = escapeHtml(appStoreUrl || playStoreWithReferrer);

    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(`<!doctype html>
<html lang="tr">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${safeBiz} — Civarımda İndir</title>
  <style>
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #0f172a; color: #fff; min-height: 100vh; display: flex; align-items: center; justify-content: center; padding: 20px; }
    .card { width: 100%; max-width: 440px; background: #1e293b; border-radius: 22px; padding: 32px 24px; text-align: center; border: 1px solid rgba(255,255,255,0.1); }
    .badge { display: inline-block; background: #0095f6; padding: 6px 14px; border-radius: 999px; font-weight: 800; font-size: 12px; letter-spacing: 1px; margin-bottom: 14px; }
    h1 { margin: 0 0 6px; font-size: 24px; }
    .sub { color: #94a3b8; font-size: 14px; line-height: 1.5; margin-bottom: 20px; }
    .code { background: #0f172a; border: 1px dashed #38bdf8; border-radius: 12px; padding: 12px; font-family: monospace; font-size: 20px; font-weight: 800; color: #38bdf8; letter-spacing: 2px; margin-bottom: 20px; }
    .btn { display: block; width: 100%; padding: 14px; border-radius: 12px; text-decoration: none; font-weight: 700; font-size: 15px; margin-bottom: 10px; box-sizing: border-box; }
    .btn-primary { background: #0095f6; color: #fff; }
    .btn-green { background: #10b981; color: #fff; }
    .btn-outline { background: transparent; color: #cbd5e1; border: 1px solid #475569; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">CİVARIMDA DAVETİ</div>
    <h1>${safeBiz}</h1>
    <p class="sub">${safeCity ? safeCity + ' • ' : ''}Civarımda uygulamasını indirerek çevrenizdeki en ucuz ve kaliteli fırsatlara, yorumlara ve özel indirim kodlarına ulaşın.</p>
    <div class="code">${safeCode}</div>
    <a class="btn btn-primary" href="${safeDeepLink}">Uygulamada Aç</a>
    <a class="btn btn-green" href="${safePlayStore}">Google Play'den İndir (Android)</a>
    ${appStoreUrl ? `<a class="btn btn-outline" href="${safeAppStore}">App Store'dan İndir (iOS)</a>` : ''}
    <p style="font-size:12px;color:#64748b;margin-top:14px">Kayıt sırasında davet kodu otomatik aktarılmazsa <b>${safeCode}</b> kodunu girebilirsiniz.</p>
  </div>
  <script>
    setTimeout(function() {
      var ua = navigator.userAgent || '';
      if (/android/i.test(ua)) {
        window.location.href = "${safeDeepLink}";
      }
    }, 300);
  </script>
</body>
</html>`);
  }

  /**
   * Android App Links doğrulaması (civarimda.com.tr DNS bağlandığında otomatik aktif olur).
   */
  @Get('.well-known/assetlinks.json')
  getAndroidAssetLinks() {
    const sha256Cert = this.configService.get<string>(
      'ANDROID_APP_LINK_SHA256',
      'REPLACE_WITH_PLAY_SIGNING_SHA256_FINGERPRINT',
    );
    return [
      {
        relation: ['delegate_permission/common.handle_all_urls'],
        target: {
          namespace: 'android_app',
          package_name: 'com.civarimda',
          sha256_cert_fingerprints: [sha256Cert],
        },
      },
    ];
  }

  /**
   * iOS Universal Links doğrulaması (civarimda.com.tr DNS bağlandığında otomatik aktif olur).
   */
  @Get('.well-known/apple-app-site-association')
  getAppleAppSiteAssociation() {
    const teamId = this.configService.get<string>('APPLE_TEAM_ID', 'REPLACE_APPLE_TEAM_ID');
    return {
      applinks: {
        apps: [],
        details: [
          {
            appID: `${teamId}.com.civarimda`,
            paths: ['/r/*', '/campaigns/*', '/places/*', '/posts/*'],
          },
        ],
      },
    };
  }
}
