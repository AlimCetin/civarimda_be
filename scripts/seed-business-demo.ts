import 'reflect-metadata';
import { DataSource } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import { User } from '../src/entities/user.entity';
import { UserCredentials } from '../src/entities/user-credentials.entity';
import { BusinessReferralCode } from '../src/entities/business-referral-code.entity';
import {
  ReferralAttribution,
  ReferralAttributionStatus,
} from '../src/entities/referral-attribution.entity';
import { BusinessSchedule } from '../src/entities/business-schedule.entity';
import { SalonServiceItem } from '../src/entities/salon-service.entity';
import {
  Appointment,
  AppointmentStatus,
} from '../src/entities/appointment.entity';
import { Campaign } from '../src/entities/campaign.entity';
import { Ad, AdScope, AdStatus, AdType } from '../src/entities/ad.entity';
import { Post, PostVisibility } from '../src/entities/post.entity';
import { Notification } from '../src/entities/notification.entity';

const TARGET_EMAIL = 'isletme@a.com';
const TARGET_PASSWORD = process.env.DEMO_BUSINESS_PASSWORD || 'Test132!';

function formatDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function createDataSource(): DataSource {
  const databaseUrl = process.env.DATABASE_URL;
  const sslEnabled =
    process.env.POSTGRES_SSL === 'true' ||
    Boolean(databaseUrl && databaseUrl.includes('sslmode=require'));

  const entities = [
    User,
    UserCredentials,
    BusinessReferralCode,
    ReferralAttribution,
    BusinessSchedule,
    SalonServiceItem,
    Appointment,
    Campaign,
    Ad,
    Post,
    Notification,
  ];

  if (databaseUrl) {
    // Strip sslmode query param so pg-connection-string does not override rejectUnauthorized: false
    const cleanUrl = (() => {
      try {
        const parsed = new URL(databaseUrl);
        parsed.searchParams.delete('sslmode');
        parsed.searchParams.delete('uselibpqcompat');
        return parsed.toString();
      } catch {
        return databaseUrl;
      }
    })();

    return new DataSource({
      type: 'postgres',
      url: cleanUrl,
      ssl: sslEnabled ? { rejectUnauthorized: false } : false,
      entities,
      synchronize: false,
    });
  }

  return new DataSource({
    type: 'postgres',
    host: process.env.POSTGRES_HOST || 'localhost',
    port: Number(process.env.POSTGRES_PORT || 5432),
    username: process.env.POSTGRES_USERNAME || 'postgres',
    password: process.env.POSTGRES_PASSWORD || 'postgres',
    database: process.env.POSTGRES_DATABASE || 'civarimda',
    ssl: sslEnabled ? { rejectUnauthorized: false } : false,
    entities,
    synchronize: false,
  });
}

async function ensureUserWithCredentials(
  dataSource: DataSource,
  params: {
    email: string;
    password: string;
    fullName: string;
    bio: string;
    isBusiness?: boolean;
    businessName?: string;
    businessCategory?: string;
    businessPhone?: string;
    businessCity?: string;
    businessAddress?: string;
    businessVerified?: boolean;
    isVerified?: boolean;
  },
): Promise<User> {
  const userRepo = dataSource.getRepository(User);
  const credRepo = dataSource.getRepository(UserCredentials);

  const normalizedEmail = params.email.trim().toLowerCase();
  const existingCred = await credRepo
    .createQueryBuilder('cred')
    .addSelect('cred.password')
    .where('LOWER(cred.email) = :email', { email: normalizedEmail })
    .getOne();

  if (existingCred) {
    const existingUser = await userRepo.findOne({
      where: { id: existingCred.userId },
    });
    if (existingUser) {
      existingUser.fullName = params.fullName;
      existingUser.bio = params.bio;
      existingUser.isVerified = params.isVerified ?? existingUser.isVerified;
      existingUser.isBusiness = params.isBusiness ?? existingUser.isBusiness;
      existingUser.businessName =
        params.businessName ?? existingUser.businessName;
      existingUser.businessCategory =
        params.businessCategory ?? existingUser.businessCategory;
      existingUser.businessPhone =
        params.businessPhone ?? existingUser.businessPhone;
      existingUser.businessCity =
        params.businessCity ?? existingUser.businessCity;
      existingUser.businessAddress =
        params.businessAddress ?? existingUser.businessAddress;
      existingUser.businessVerified =
        params.businessVerified ?? existingUser.businessVerified;
      await userRepo.save(existingUser);

      existingCred.password = await bcrypt.hash(params.password, 12);
      existingCred.failedLoginAttempts = 0;
      existingCred.lockedUntil = null;
      await credRepo.save(existingCred);
      return existingUser;
    }
  }

  const user = userRepo.create({
    fullName: params.fullName,
    bio: params.bio,
    isVerified: params.isVerified ?? false,
    isBusiness: params.isBusiness ?? false,
    businessName: params.businessName ?? null,
    businessCategory: params.businessCategory ?? null,
    businessPhone: params.businessPhone ?? null,
    businessCity: params.businessCity ?? null,
    businessAddress: params.businessAddress ?? null,
    businessVerified: params.businessVerified ?? false,
    role: 'user',
  });
  const savedUser = await userRepo.save(user);

  const hashedPassword = await bcrypt.hash(params.password, 12);
  const cred = credRepo.create({
    userId: savedUser.id,
    email: normalizedEmail,
    password: hashedPassword,
    failedLoginAttempts: 0,
    lockedUntil: null,
    tokenVersion: 1,
  });
  await credRepo.save(cred);

  return savedUser;
}

async function run() {
  const dataSource = createDataSource();
  await dataSource.initialize();

  try {
    console.log('Veritabanı bağlantısı kuruldu. Non-destructive seed başlıyor...');

    // 1. Ana işletme hesabı: isletme@a.com
    const businessUser = await ensureUserWithCredentials(dataSource, {
      email: TARGET_EMAIL,
      password: TARGET_PASSWORD,
      fullName: 'Moda Kuaför & Bakım',
      bio: 'Kadıköy Moda\'da modern saç kesimi, sakal bakımı ve cilt bakımı hizmeti. Civarımda QR ile ilk randevuda %15 indirim!',
      isVerified: true,
      isBusiness: true,
      businessName: 'Moda Kuaför & Bakım',
      businessCategory: 'Kuaför',
      businessPhone: '+905551234567',
      businessCity: 'İstanbul',
      businessAddress: 'Caferağa Mah. Moda Cad. No: 42, Kadıköy / İstanbul',
      businessVerified: true,
    });
    console.log(`✔ İşletme hesabı hazır: ${TARGET_EMAIL} (id: ${businessUser.id})`);

    // 2. Demo müşteri hesapları (randevu ve QR attribution için)
    const customer1 = await ensureUserWithCredentials(dataSource, {
      email: 'demo.musteri1@civarimda.test',
      password: TARGET_PASSWORD,
      fullName: 'Caner Demir',
      bio: 'Kadıköy sakini, yerel esnaf keşifleri.',
      isVerified: true,
    });
    const customer2 = await ensureUserWithCredentials(dataSource, {
      email: 'demo.musteri2@civarimda.test',
      password: TARGET_PASSWORD,
      fullName: 'Elif Kaya',
      bio: 'İstanbul\'da yeni yerler ve indirimler.',
      isVerified: true,
    });
    console.log('✔ Demo müşteri hesapları hazır (Caner Demir, Elif Kaya).');

    // 3. İşletme QR Referans Kodu
    const refRepo = dataSource.getRepository(BusinessReferralCode);
    let refCode = await refRepo.findOne({
      where: { businessUserId: businessUser.id },
    });
    if (!refCode) {
      refCode = refRepo.create({
        businessUserId: businessUser.id,
        code: 'ESN-MODA01',
        businessName: 'Moda Kuaför & Bakım',
        city: 'İstanbul',
        scanCount: 84,
        registeredUserCount: 32,
        verifiedUserCount: 28,
        flaggedFraudCount: 2,
        rewardedMilestones: 0,
        isActive: true,
      });
      refCode = await refRepo.save(refCode);
      console.log(`✔ QR referans kodu oluşturuldu: ${refCode.code}`);
    } else {
      console.log(`• QR referans kodu zaten mevcut: ${refCode.code}`);
    }

    // 4. QR Referans Attribution kayıtları
    const attrRepo = dataSource.getRepository(ReferralAttribution);
    for (const [idx, cust] of [customer1, customer2].entries()) {
      const exists = await attrRepo.findOne({
        where: { referredUserId: cust.id },
      });
      if (!exists) {
        await attrRepo.save(
          attrRepo.create({
            referralCodeId: refCode.id,
            businessUserId: businessUser.id,
            referredUserId: cust.id,
            codeUsed: refCode.code,
            deviceFingerprint: `demo-device-${idx + 1}`,
            ipAddress: `192.0.2.${10 + idx}`,
            status: ReferralAttributionStatus.VERIFIED,
            flagReason: null,
          }),
        );
      }
    }
    console.log('✔ QR attribution kayıtları hazır.');

    // 5. Haftalık çalışma takvimi (Pazar kapalı, Pzt-Cmt 09:00-20:00)
    const scheduleRepo = dataSource.getRepository(BusinessSchedule);
    for (let day = 0; day <= 6; day++) {
      const existing = await scheduleRepo.findOne({
        where: { businessUserId: businessUser.id, dayOfWeek: day },
      });
      if (!existing) {
        await scheduleRepo.save(
          scheduleRepo.create({
            businessUserId: businessUser.id,
            dayOfWeek: day,
            isOpen: day !== 0,
            openTime: '09:00',
            closeTime: '20:00',
            breakStart: day === 0 ? null : '12:30',
            breakEnd: day === 0 ? null : '13:30',
            slotIntervalMinutes: 30,
          }),
        );
      }
    }
    console.log('✔ Haftalık çalışma saatleri hazır.');

    // 6. Kuaför / Bakım hizmetleri
    const serviceRepo = dataSource.getRepository(SalonServiceItem);
    const serviceDefs = [
      {
        name: 'Saç Kesimi & Şekillendirme',
        description: 'Yüz tipine uygun modern kesim, yıkama ve fön dahil.',
        durationMinutes: 40,
        price: 350,
      },
      {
        name: 'Sakal Tıraşı & Bakım',
        description: 'Sıcak havlu kompres, ustura çizimi ve nemlendirici yağ bakımı.',
        durationMinutes: 25,
        price: 200,
      },
      {
        name: 'Saç + Sakal Kombo Paket',
        description: 'Komple saç kesimi, sakal bakımı ve ferahlatıcı tonik uygulaması.',
        durationMinutes: 60,
        price: 500,
      },
      {
        name: 'Cilt Bakımı & Kil Maskesi',
        description: 'Buharlı gözenek temizliği, kil maskesi ve yatıştırıcı serum.',
        durationMinutes: 35,
        price: 400,
      },
    ];
    const savedServices: SalonServiceItem[] = [];
    for (const def of serviceDefs) {
      let item = await serviceRepo.findOne({
        where: { businessUserId: businessUser.id, name: def.name },
      });
      if (!item) {
        item = await serviceRepo.save(
          serviceRepo.create({
            businessUserId: businessUser.id,
            name: def.name,
            description: def.description,
            durationMinutes: def.durationMinutes,
            price: def.price,
            currency: 'TRY',
            isActive: true,
          }),
        );
      }
      savedServices.push(item);
    }
    console.log(`✔ ${savedServices.length} hizmet kalemi hazır.`);

    // 7. Örnek randevular
    const apptRepo = dataSource.getRepository(Appointment);
    const existingAppts = await apptRepo.count({
      where: { businessUserId: businessUser.id },
    });
    if (existingAppts === 0) {
      const tomorrow = new Date(Date.now() + 86400000);
      const yesterday = new Date(Date.now() - 86400000);
      await apptRepo.save([
        apptRepo.create({
          businessUserId: businessUser.id,
          customerId: customer1.id,
          serviceId: savedServices[2].id,
          serviceName: savedServices[2].name,
          durationMinutes: savedServices[2].durationMinutes,
          price: savedServices[2].price,
          appointmentDate: formatDate(tomorrow),
          startTime: '11:00',
          endTime: '12:00',
          status: AppointmentStatus.CONFIRMED,
          requestedTreatment: 'Klasik yanlar kısa, üstler doğal kalsın.',
          customerNote: 'QR indirim kodunu kullanacağım.',
          businessNote: 'Onaylandı, bekliyoruz.',
        }),
        apptRepo.create({
          businessUserId: businessUser.id,
          customerId: customer2.id,
          serviceId: savedServices[3].id,
          serviceName: savedServices[3].name,
          durationMinutes: savedServices[3].durationMinutes,
          price: savedServices[3].price,
          appointmentDate: formatDate(tomorrow),
          startTime: '15:00',
          endTime: '15:35',
          status: AppointmentStatus.PENDING,
          requestedTreatment: 'Hassas ciltler için nemlendirici ağırlıklı bakım.',
          customerNote: 'İlk kez geleceğim.',
          businessNote: '',
        }),
        apptRepo.create({
          businessUserId: businessUser.id,
          customerId: customer1.id,
          serviceId: savedServices[0].id,
          serviceName: savedServices[0].name,
          durationMinutes: savedServices[0].durationMinutes,
          price: savedServices[0].price,
          appointmentDate: formatDate(yesterday),
          startTime: '14:00',
          endTime: '14:40',
          status: AppointmentStatus.COMPLETED,
          requestedTreatment: 'Hafif kısaltma ve şekillendirme.',
          customerNote: '',
          businessNote: 'Tamamlandı.',
        }),
      ]);
      console.log('✔ 3 örnek randevu eklendi.');
    } else {
      console.log(`• İşletmeye ait ${existingAppts} randevu zaten mevcut.`);
    }

    // 8. İndirim kampanyaları
    const campaignRepo = dataSource.getRepository(Campaign);
    const now = new Date();
    const in14Days = new Date(now.getTime() + 14 * 86400000);
    const in30Days = new Date(now.getTime() + 30 * 86400000);
    const campaignDefs = [
      {
        title: 'İlk Randevuda %15 İndirim',
        description:
          'Civarımda üzerinden ilk kez randevu alan tüm misafirlerimize saç ve sakal hizmetlerinde %15 indirim!',
        discountRate: '%15',
        maxClaims: 100,
        currentClaims: 24,
        endDate: in30Days,
      },
      {
        title: 'Cilt Bakımında %20 Bahar Fırsatı',
        description:
          'Buharlı gözenek temizliği ve kil maskesi seansında Civarımda kullanıcılarına özel %20 indirim.',
        discountRate: '%20',
        maxClaims: 50,
        currentClaims: 12,
        endDate: in14Days,
      },
    ];
    for (const def of campaignDefs) {
      const exists = await campaignRepo.findOne({
        where: { userId: businessUser.id, title: def.title },
      });
      if (!exists) {
        await campaignRepo.save(
          campaignRepo.create({
            userId: businessUser.id,
            title: def.title,
            description: def.description,
            imageUrl: null,
            city: 'İstanbul',
            latitude: 40.9854,
            longitude: 29.0268,
            businessName: 'Moda Kuaför & Bakım',
            discountRate: def.discountRate,
            maxClaims: def.maxClaims,
            currentClaims: def.currentClaims,
            startDate: now,
            endDate: def.endDate,
            hasCode: true,
            likes: [customer1.id, customer2.id],
            commentCount: 2,
          }),
        );
      }
    }
    console.log('✔ İndirim kampanyaları hazır.');

    // 9. Aktif ücretsiz bölgesel reklam (7 gün / 500 gösterim)
    const adRepo = dataSource.getRepository(Ad);
    const existingAd = await adRepo.findOne({
      where: {
        createdBy: businessUser.id,
        title: 'Moda Kuaför — İlk Randevuda %15 İndirim',
      },
    });
    if (!existingAd) {
      await adRepo.save(
        adRepo.create({
          title: 'Moda Kuaför — İlk Randevuda %15 İndirim',
          type: AdType.IMAGE,
          mediaUrl: 'https://placehold.co/1080x1080/0b1b32/ffffff.png?text=Moda+Kuafor+%2515',
          linkUrl: 'https://civarimda.com.tr/r/ESN-MODA01',
          description:
            'Kadıköy Moda\'da Civarımda kullanıcılarına özel ilk randevuda %15 indirim fırsatı!',
          status: AdStatus.ACTIVE,
          startDate: now,
          endDate: new Date(now.getTime() + 7 * 86400000),
          clickCount: 19,
          viewCount: 148,
          impressionCount: 148,
          createdBy: businessUser.id,
          scope: AdScope.REGIONAL,
          city: 'İstanbul',
          isFreeTier: true,
          businessPhone: '+905551234567',
          packageId: null,
          maxImpressions: 500,
          budget: 0,
          spentAmount: 0,
        }),
      );
      console.log('✔ Örnek ücretsiz bölgesel reklam eklendi (148/500 gösterim).');
    } else {
      console.log('• Örnek reklam zaten mevcut.');
    }

    // 10. Örnek gönderiler
    const postRepo = dataSource.getRepository(Post);
    const postDefs = [
      'Moda Kuaför & Bakım artık Civarımda\'da! Kapımızdaki QR kodu okutup ilk randevunuzda %15 indirim kazanabilirsiniz.',
      'Hafta içi 09:00–12:00 arası sakin saatlerimizde online randevu alarak beklemeden hizmet alabilirsiniz.',
    ];
    for (const caption of postDefs) {
      const exists = await postRepo.findOne({
        where: { userId: businessUser.id, caption },
      });
      if (!exists) {
        await postRepo.save(
          postRepo.create({
            userId: businessUser.id,
            image: null,
            video: null,
            caption,
            likes: [customer1.id, customer2.id],
            commentCount: 0,
            isHidden: false,
            isPrivate: false,
            visibility: PostVisibility.PUBLIC,
            allowedUsers: [],
            hiddenFromFollowers: [],
          }),
        );
      }
    }
    console.log('✔ Örnek işletme gönderileri hazır.');

    // 11. Örnek bildirimler
    const notifRepo = dataSource.getRepository(Notification);
    const existingNotifs = await notifRepo.count({
      where: { userId: businessUser.id },
    });
    if (existingNotifs === 0) {
      await notifRepo.save([
        notifRepo.create({
          userId: businessUser.id,
          fromUserId: customer1.id,
          type: 'like',
          postOwnerName: 'Moda Kuaför & Bakım',
          isFollowerNotification: false,
          read: false,
        }),
        notifRepo.create({
          userId: businessUser.id,
          fromUserId: customer2.id,
          type: 'follow',
          postOwnerName: 'Moda Kuaför & Bakım',
          isFollowerNotification: true,
          read: false,
        }),
      ]);
      console.log('✔ Örnek bildirimler eklendi.');
    }

    console.log('\n🎉 Tamamlandı! Giriş bilgileri:');
    console.log(`   E-posta : ${TARGET_EMAIL}`);
    console.log(`   Şifre   : ${TARGET_PASSWORD}`);
    console.log(`   QR Kod  : ${refCode.code}`);
  } finally {
    await dataSource.destroy();
  }
}

run().catch((err) => {
  console.error('Seed hatası:', err);
  process.exit(1);
});
