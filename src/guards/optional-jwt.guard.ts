import { Injectable } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';

/**
 * Token varsa kullanıcıyı `req.user` olarak ekler; yoksa veya geçersizse hata fırlatmadan
 * misafir (null) olarak devam eder. Public + kişiselleştirilmiş (engelleme / isLiked) uçlar içindir.
 */
@Injectable()
export class OptionalJwtAuthGuard extends AuthGuard('jwt') {
  handleRequest(_err: any, user: any) {
    return user || null;
  }
}
