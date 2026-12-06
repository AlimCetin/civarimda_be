import {
  Body,
  Controller,
  Get,
  Headers,
  Param,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from '../guards/jwt.guard';
import { CurrentUser } from '../common/decorators/user.decorator';
import { User } from '../entities/user.entity';
import { PaymentsService } from './payments.service';
import { InitiateCheckoutDto, PaymentWebhookDto } from './dto/payment.dto';

@Controller('payments')
export class PaymentsController {
  constructor(private readonly paymentsService: PaymentsService) {}

  @Post('packages/:packageId/checkout')
  @UseGuards(JwtAuthGuard)
  async initiateCheckout(
    @Param('packageId') packageId: string,
    @Body() dto: InitiateCheckoutDto,
    @CurrentUser() user: User,
    @Req() req: Request,
  ) {
    const clientIp = (req.headers['x-forwarded-for']?.toString().split(',')[0] || req.ip || '127.0.0.1').trim();
    return this.paymentsService.initiateCheckout(user.id, packageId, dto, clientIp);
  }

  /**
   * İyzico Checkout Form dönüş ucu (form-urlencoded `token` ile gelir).
   */
  @Post('iyzico/callback')
  async iyzicoCallback(@Req() req: Request, @Res() res: Response) {
    try {
      const token = String((req.body as any)?.token || '').trim();
      const result = await this.paymentsService.confirmIyzicoCallback(token);
      const isPaid = result.purchase?.paymentStatus === 'paid';
      const title = isPaid ? 'Ödeme Başarılı' : 'Ödeme Tamamlanamadı';
      const msg = isPaid
        ? 'Reklam paketi krediniz hesabınıza tanımlandı. Uygulamaya dönebilirsiniz.'
        : 'Ödeme onaylanmadı. Lütfen uygulamaya dönüp tekrar deneyin.';
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(
        `<!doctype html><html lang="tr"><head><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><title>${title}</title></head><body style="font-family:sans-serif;text-align:center;padding:40px;background:#0f172a;color:#fff"><h2>${title}</h2><p>${msg}</p><p><a href="civarimda://business-ads" style="display:inline-block;margin-top:16px;padding:12px 24px;background:#0095f6;color:#fff;border-radius:8px;text-decoration:none;font-weight:700">Uygulamaya Dön</a></p></body></html>`,
      );
    } catch {
      res.status(400).setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(
        '<!doctype html><html lang="tr"><body style="font-family:sans-serif;text-align:center;padding:40px"><h2>Ödeme Doğrulanamadı</h2><p>Lütfen uygulamaya dönüp tekrar deneyin.</p></body></html>',
      );
    }
  }

  @Post('sandbox/:purchaseId/complete')
  @UseGuards(JwtAuthGuard)
  async completeSandboxCheckout(
    @Param('purchaseId') purchaseId: string,
    @CurrentUser() user: User,
  ) {
    return this.paymentsService.completeSandboxCheckout(user.id, purchaseId);
  }

  @Get('purchases/:purchaseId')
  @UseGuards(JwtAuthGuard)
  async getPurchaseStatus(
    @Param('purchaseId') purchaseId: string,
    @CurrentUser() user: User,
  ) {
    return this.paymentsService.getPurchaseStatus(user.id, purchaseId);
  }

  @Post('webhook/:provider')
  async handleWebhook(
    @Param('provider') provider: string,
    @Headers('x-payment-signature') signature: string,
    @Body() dto: PaymentWebhookDto,
  ) {
    return this.paymentsService.handleWebhook(provider, signature || '', dto);
  }

  @Get('my-purchases')
  @UseGuards(JwtAuthGuard)
  async getMyPurchases(@CurrentUser() user: User) {
    return this.paymentsService.getMyPurchases(user.id);
  }
}
