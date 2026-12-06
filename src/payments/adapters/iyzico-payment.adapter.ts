import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';
import {
  IPaymentProvider,
  PaymentCheckoutRequest,
  PaymentCheckoutResult,
  PaymentWebhookPayload,
} from '../payment-provider.interface';

export interface IyzicoRetrieveResult {
  isPaid: boolean;
  conversationId: string | null;
  paymentId: string | null;
  paymentStatus: string;
  errorMessage?: string;
}

/**
 * İyzico Checkout Form v2 üretim adaptörü.
 * IYZICO_API_KEY ve IYZICO_SECRET_KEY tanımlı olduğunda gerçek (veya sandbox) İyzico API ile çalışır.
 */
@Injectable()
export class IyzicoPaymentAdapter implements IPaymentProvider {
  readonly name = 'iyzico' as const;

  constructor(private readonly configService: ConfigService) {}

  private buildAuthHeader(apiKey: string, secretKey: string, uriPath: string, payloadString: string) {
    const randomKey = crypto.randomBytes(8).toString('hex');
    const signature = crypto
      .createHmac('sha256', secretKey)
      .update(`${randomKey}${uriPath}${payloadString}`)
      .digest('hex');

    const authString = Buffer.from(
      `apiKey:${apiKey}&randomKey:${randomKey}&signature:${signature}`,
    ).toString('base64');

    return {
      Authorization: `IYZWSv2 ${authString}`,
      'x-iyzi-rnd': randomKey,
    };
  }

  private getCredentials() {
    const apiKey = this.configService.get<string>('IYZICO_API_KEY');
    const secretKey = this.configService.get<string>('IYZICO_SECRET_KEY');
    const baseUrl = this.configService.get<string>(
      'IYZICO_BASE_URL',
      'https://sandbox-api.iyzipay.com',
    );
    if (!apiKey || !secretKey) {
      throw new ServiceUnavailableException(
        'Ödeme sağlayıcısı (iyzico) API anahtarları henüz yapılandırılmamış.',
      );
    }
    return { apiKey, secretKey, baseUrl };
  }

  async initiateCheckout(req: PaymentCheckoutRequest): Promise<PaymentCheckoutResult> {
    const { apiKey, secretKey, baseUrl } = this.getCredentials();

    const fullNameParts = (req.buyer?.fullName || 'Civarımda İşletme').trim().split(/\s+/);
    const firstName = fullNameParts[0] || 'İşletme';
    const lastName = fullNameParts.slice(1).join(' ') || 'Sahibi';
    const city = req.buyer?.city || 'Istanbul';
    const address = req.buyer?.address || `${city}, Türkiye`;
    const priceStr = req.amount.toFixed(2);
    const uriPath = '/payment/iyzipos/checkoutform/initialize/auth/ecom';

    const body = {
      locale: 'tr',
      conversationId: req.purchaseId,
      price: priceStr,
      paidPrice: priceStr,
      currency: req.currency || 'TRY',
      basketId: req.packageId,
      paymentGroup: 'PRODUCT',
      callbackUrl:
        req.callbackUrl ||
        `${this.configService.get<string>('APP_PUBLIC_URL', 'https://civarimda.com.tr').replace(/\/$/, '')}/api/payments/iyzico/callback`,
      enabledInstallments: [1],
      buyer: {
        id: req.userId,
        name: firstName,
        surname: lastName,
        gsmNumber: req.buyer?.phone || '+905000000000',
        email: req.buyer?.email || 'isletme@civarimda.com.tr',
        identityNumber: '11111111111',
        registrationAddress: address,
        ip: req.buyer?.ip || '127.0.0.1',
        city,
        country: 'Turkey',
      },
      shippingAddress: {
        contactName: `${firstName} ${lastName}`,
        city,
        country: 'Turkey',
        address,
      },
      billingAddress: {
        contactName: `${firstName} ${lastName}`,
        city,
        country: 'Turkey',
        address,
      },
      basketItems: [
        {
          id: req.packageId,
          name: req.packageName,
          category1: 'Reklam Paketi',
          itemType: 'VIRTUAL',
          price: priceStr,
        },
      ],
    };

    const payloadString = JSON.stringify(body);
    const authHeaders = this.buildAuthHeader(apiKey, secretKey, uriPath, payloadString);

    const response = await fetch(`${baseUrl}${uriPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: payloadString,
    });

    const data = (await response.json()) as {
      status?: string;
      token?: string;
      paymentPageUrl?: string;
      errorMessage?: string;
    };

    if (!response.ok || data.status !== 'success' || !data.token) {
      throw new ServiceUnavailableException(
        data.errorMessage || 'iyzico ödeme oturumu başlatılamadı.',
      );
    }

    return {
      provider: 'iyzico',
      paymentToken: data.token,
      checkoutUrl: data.paymentPageUrl || null,
      status: 'pending',
    };
  }

  /**
   * İyzico callback token'ını sunucu tarafında İyzico API'den doğrulayarak ödeme durumunu kesinleştirir.
   */
  async retrieveCheckoutResult(token: string): Promise<IyzicoRetrieveResult> {
    const { apiKey, secretKey, baseUrl } = this.getCredentials();
    const uriPath = '/payment/iyzipos/checkoutform/auth/ecom/detail';
    const body = { locale: 'tr', token };
    const payloadString = JSON.stringify(body);
    const authHeaders = this.buildAuthHeader(apiKey, secretKey, uriPath, payloadString);

    const response = await fetch(`${baseUrl}${uriPath}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: payloadString,
    });

    const data = (await response.json()) as {
      status?: string;
      paymentStatus?: string;
      conversationId?: string;
      paymentId?: string;
      errorMessage?: string;
    };

    const isPaid = response.ok && data.status === 'success' && data.paymentStatus === 'SUCCESS';
    return {
      isPaid,
      conversationId: data.conversationId || null,
      paymentId: data.paymentId || null,
      paymentStatus: data.paymentStatus || data.status || 'FAILURE',
      errorMessage: data.errorMessage,
    };
  }

  verifyWebhookSignature(payload: PaymentWebhookPayload, signature: string): boolean {
    const secret =
      this.configService.get<string>('IYZICO_WEBHOOK_SECRET') ||
      this.configService.get<string>('IYZICO_SECRET_KEY');
    if (!secret || !signature || !payload.purchaseId) return false;

    const expected = crypto
      .createHmac('sha256', secret)
      .update(`${payload.purchaseId}:${payload.paymentReference || ''}:${payload.status}`)
      .digest('hex');

    const sigBuf = Buffer.from(signature, 'utf8');
    const expBuf = Buffer.from(expected, 'utf8');
    if (sigBuf.length !== expBuf.length) return false;
    return crypto.timingSafeEqual(sigBuf, expBuf);
  }
}
