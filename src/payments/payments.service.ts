import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { AdPackage } from '../entities/ad-package.entity';
import { AdPurchase, PaymentStatus } from '../entities/ad-purchase.entity';
import { User } from '../entities/user.entity';
import { UserCredentials } from '../entities/user-credentials.entity';
import { isValidId } from '../common/utils/id.util';
import { IPaymentProvider } from './payment-provider.interface';
import { MockPaymentAdapter } from './adapters/mock-payment.adapter';
import { IyzicoPaymentAdapter } from './adapters/iyzico-payment.adapter';
import { InitiateCheckoutDto, PaymentWebhookDto } from './dto/payment.dto';

@Injectable()
export class PaymentsService {
  constructor(
    @InjectRepository(AdPackage) private readonly packageRepo: Repository<AdPackage>,
    @InjectRepository(AdPurchase) private readonly purchaseRepo: Repository<AdPurchase>,
    @InjectRepository(User) private readonly userRepo: Repository<User>,
    @InjectRepository(UserCredentials) private readonly credentialsRepo: Repository<UserCredentials>,
    private readonly configService: ConfigService,
    private readonly dataSource: DataSource,
    private readonly mockAdapter: MockPaymentAdapter,
    private readonly iyzicoAdapter: IyzicoPaymentAdapter,
  ) {}

  private getActiveProvider(explicit?: string): IPaymentProvider {
    const providerName = (
      explicit || this.configService.get<string>('PAYMENT_PROVIDER', 'mock')
    ).toLowerCase();
    if (providerName === 'iyzico') {
      return this.iyzicoAdapter;
    }
    return this.mockAdapter;
  }

  async initiateCheckout(
    userId: string,
    packageId: string,
    dto: InitiateCheckoutDto,
    clientIp?: string,
  ) {
    if (!isValidId(packageId)) {
      throw new BadRequestException('Geçersiz paket kimliği.');
    }

    const [user, creds, pkg] = await Promise.all([
      this.userRepo.findOne({ where: { id: userId } }),
      this.credentialsRepo.findOne({ where: { userId } }),
      this.packageRepo.findOne({ where: { id: packageId, isActive: true } }),
    ]);

    if (!user || !user.isBusiness || !user.businessName) {
      throw new ForbiddenException(
        'Reklam paketi satın alabilmek için önce işletme profilinizi tamamlamalısınız.',
      );
    }
    if (!pkg) {
      throw new NotFoundException('Reklam paketi bulunamadı.');
    }

    const purchase = this.purchaseRepo.create({
      userId,
      packageId: pkg.id,
      amountPaid: Number(pkg.price),
      currency: pkg.currency,
      paymentStatus: PaymentStatus.PENDING,
      paymentReference: null,
      remainingAdCredits: 0,
    });
    const saved = await this.purchaseRepo.save(purchase);

    const provider = this.getActiveProvider();
    const checkout = await provider.initiateCheckout({
      purchaseId: saved.id,
      userId,
      packageId: pkg.id,
      packageName: pkg.name,
      amount: Number(pkg.price),
      currency: pkg.currency,
      callbackUrl: dto.callbackUrl,
      buyer: {
        fullName: user.fullName || user.businessName,
        email: creds?.email || 'isletme@civarimda.com.tr',
        phone: user.businessPhone || '+905000000000',
        city: user.businessCity || 'Istanbul',
        address: user.businessAddress || `${user.businessCity || 'Istanbul'}, Türkiye`,
        ip: clientIp || '127.0.0.1',
      },
    });

    await this.purchaseRepo.update(
      { id: saved.id },
      { paymentReference: checkout.paymentToken },
    );

    // Production ortamında test imzasını asla dışarı sızdırma
    const safeCheckout = { ...checkout };
    if (this.configService.get<string>('NODE_ENV') === 'production') {
      delete safeCheckout.testWebhookSignature;
    }

    return {
      purchaseId: saved.id,
      package: pkg,
      checkout: safeCheckout,
    };
  }

  /**
   * İyzico ödeme sayfası dönüşünde token'ı sunucu tarafından İyzico API'sine sorarak doğrular.
   */
  async confirmIyzicoCallback(token: string) {
    if (!token || !token.trim()) {
      throw new BadRequestException('İyzico ödeme token bilgisi eksik.');
    }

    const result = await this.iyzicoAdapter.retrieveCheckoutResult(token.trim());
    if (!result.conversationId) {
      throw new BadRequestException(result.errorMessage || 'İyzico ödeme kaydı eşleştirilemedi.');
    }

    return this.finalizePurchase(
      result.conversationId,
      result.isPaid ? 'paid' : 'failed',
      result.paymentId || token.trim(),
    );
  }

  /**
   * Yalnızca geliştirme/sandbox modunda (`PAYMENT_PROVIDER=mock` ve production dışı) test ödemesini tamamlar.
   */
  async completeSandboxCheckout(userId: string, purchaseId: string) {
    const providerName = this.configService.get<string>('PAYMENT_PROVIDER', 'mock').toLowerCase();
    const isProd = this.configService.get<string>('NODE_ENV') === 'production';
    if (providerName !== 'mock' || isProd) {
      throw new ForbiddenException(
        'Test ödemesi yalnızca sandbox (mock) ortamında kullanılabilir. Lütfen İyzico ödeme sayfasını tamamlayın.',
      );
    }

    if (!isValidId(purchaseId)) {
      throw new BadRequestException('Geçersiz satın alma kimliği.');
    }

    const existing = await this.purchaseRepo.findOne({ where: { id: purchaseId, userId } });
    if (!existing) {
      throw new NotFoundException('Ödeme kaydı bulunamadı.');
    }

    return this.finalizePurchase(purchaseId, 'paid', `MOCK-PAID-${Date.now()}`);
  }

  private async finalizePurchase(
    purchaseId: string,
    status: 'paid' | 'failed',
    paymentReference: string,
  ) {
    return this.dataSource.transaction(async (manager) => {
      const purchase = await manager.findOne(AdPurchase, {
        where: { id: purchaseId },
        lock: { mode: 'pessimistic_write' },
      });

      if (!purchase) {
        throw new NotFoundException('Ödeme kaydı bulunamadı.');
      }

      if (purchase.paymentStatus === PaymentStatus.PAID) {
        return { success: true, alreadyProcessed: true, purchase };
      }

      if (status === 'paid') {
        purchase.paymentStatus = PaymentStatus.PAID;
        purchase.remainingAdCredits = 1;
        purchase.paymentReference = paymentReference;
      } else {
        purchase.paymentStatus = PaymentStatus.FAILED;
        purchase.remainingAdCredits = 0;
      }

      const updated = await manager.save(AdPurchase, purchase);
      return { success: true, alreadyProcessed: false, purchase: updated };
    });
  }

  async handleWebhook(
    providerName: string,
    signature: string,
    dto: PaymentWebhookDto,
  ) {
    if (providerName !== 'mock' && providerName !== 'iyzico') {
      throw new BadRequestException('Desteklenmeyen ödeme sağlayıcısı.');
    }

    const provider = this.getActiveProvider(providerName);
    const isValid = provider.verifyWebhookSignature(dto, signature);
    if (!isValid) {
      throw new UnauthorizedException('Geçersiz ödeme webhook imzası.');
    }

    return this.finalizePurchase(
      dto.purchaseId,
      dto.status,
      dto.paymentReference || `${provider.name}-${Date.now()}`,
    );
  }

  async getPurchaseStatus(userId: string, purchaseId: string) {
    if (!isValidId(purchaseId)) {
      throw new BadRequestException('Geçersiz satın alma kimliği.');
    }
    const purchase = await this.purchaseRepo.findOne({
      where: { id: purchaseId, userId },
    });
    if (!purchase) {
      throw new NotFoundException('Ödeme kaydı bulunamadı.');
    }
    return purchase;
  }

  async getMyPurchases(userId: string) {
    return this.purchaseRepo.find({
      where: { userId },
      order: { createdAt: 'DESC' },
    });
  }
}
