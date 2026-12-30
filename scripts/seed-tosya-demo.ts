import 'reflect-metadata';
import { DataSource } from 'typeorm';
import * as bcrypt from 'bcryptjs';
import * as crypto from 'crypto';
import { User } from '../src/entities/user.entity';
import { UserCredentials } from '../src/entities/user-credentials.entity';
import { Place } from '../src/entities/place.entity';
import { Campaign } from '../src/entities/campaign.entity';
import {
  RegionalNews,
  NewsCategory,
  NewsScope,
} from '../src/entities/regional-news.entity';
import { Confession, ConfessionStatus } from '../src/entities/confession.entity';
import { Post, PostVisibility } from '../src/entities/post.entity';

function createDataSource(): DataSource {
  const databaseUrl = process.env.DATABASE_URL;
  const sslEnabled =
    process.env.POSTGRES_SSL === 'true' ||
    Boolean(databaseUrl && databaseUrl.includes('sslmode=require'));

  const entities = [
    User,
    UserCredentials,
    Place,
    Campaign,
    RegionalNews,
    Confession,
    Post,
  ];

  if (databaseUrl) {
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

async function run() {
  const dataSource = createDataSource();
  await dataSource.initialize();

  try {
    const userRepo = dataSource.getRepository(User);
    const credRepo = dataSource.getRepository(UserCredentials);
    const placeRepo = dataSource.getRepository(Place);
    const campaignRepo = dataSource.getRepository(Campaign);
    const newsRepo = dataSource.getRepository(RegionalNews);
    const confessionRepo = dataSource.getRepository(Confession);
    const postRepo = dataSource.getRepository(Post);

    // 1. Mevcut Ali hesabını bul (şifresine/bilgilerine dokunmadan)
    const aliUser = await userRepo
      .createQueryBuilder('u')
      .where('u.deletedAt IS NULL')
      .andWhere("LOWER(u.fullName) LIKE '%ali%'")
      .orderBy('u.createdAt', 'ASC')
      .getOne();

    // 2. Tosya yerel işletme demo hesabı (yoksa oluştur)
    const tosyaEmail = 'tosya.esnaf@civarimda.test';
    let tosyaCred = await credRepo
      .createQueryBuilder('c')
      .where('LOWER(c.email) = :email', { email: tosyaEmail })
      .getOne();

    let tosyaBiz: User | null = tosyaCred
      ? await userRepo.findOne({ where: { id: tosyaCred.userId } })
      : null;

    if (!tosyaBiz) {
      tosyaBiz = await userRepo.save(
        userRepo.create({
          fullName: 'Tosya Yöresel Lezzetler',
          bio: 'Tosya merkezde yöresel ürünler, kahve ve fırın lezzetleri.',
          isVerified: true,
          isBusiness: true,
          businessName: 'Tosya Yöresel Lezzetler',
          businessCategory: 'Yöresel & Kafe',
          businessPhone: '+905553703737',
          businessCity: 'Tosya',
          businessAddress: 'Cumhuriyet Meydanı No: 18, Tosya / Kastamonu',
          businessVerified: true,
          role: 'user',
        }),
      );
      const hashedPassword = await bcrypt.hash('Test132!', 12);
      tosyaCred = await credRepo.save(
        credRepo.create({
          userId: tosyaBiz.id,
          email: tosyaEmail,
          password: hashedPassword,
          tokenVersion: 1,
        }),
      );
      console.log(`✔ Tosya işletme hesabı oluşturuldu: ${tosyaEmail}`);
    }

    const ownerId = aliUser?.id || tosyaBiz.id;
    console.log(
      `✔ Hedef kullanıcı: ${aliUser ? `${aliUser.fullName} (${aliUser.id})` : tosyaBiz.fullName}`,
    );

    // 3. Tosya Turistik & Gizli Kalmış Yerler
    const placesData: Array<Partial<Place>> = [
      {
        name: 'Dipsizgöl Tabiat Parkı',
        description:
          'Tosya merkeze 12 km mesafede çam ormanlarıyla çevrili krater gölü, yürüyüş parkuru ve piknik alanları.',
        imageUrl: 'https://placehold.co/1080x720/0b1b32/ffffff.png?text=Dipsizgol+Tabiat+Parki',
        city: 'Tosya',
        latitude: 41.0642,
        longitude: 34.0938,
        businessName: 'Dipsizgöl Tabiat Parkı',
        category: 'Doğa & Piknik',
        address: 'Dipsizgöl Mevkii, Tosya / Kastamonu',
        workingHours: '08:00 - 21:00',
        entryFee: 'Araç 45 ₺ / Yaya Ücretsiz',
        priceLevel: 'budget',
        isHiddenGem: false,
        averageRating: 4.8,
        ratingCount: 34,
      },
      {
        name: 'Tosya Kalesi & Kent Seyir Tepesi',
        description:
          'Tosya ovasını ve tarihi mahalleleri kuş bakışı görebileceğiniz, gün batımı için ideal tarihi seyir noktası.',
        imageUrl: 'https://placehold.co/1080x720/1e293b/ffffff.png?text=Tosya+Kalesi',
        city: 'Tosya',
        latitude: 41.0195,
        longitude: 34.0352,
        businessName: 'Tosya Kalesi',
        category: 'Tarihi Mekan',
        address: 'Kale Mahallesi, Tosya / Kastamonu',
        workingHours: '24 Saat Açık',
        entryFee: 'Ücretsiz',
        priceLevel: 'free',
        isHiddenGem: true,
        averageRating: 4.6,
        ratingCount: 19,
      },
      {
        name: 'Yeşil Göl & Seki Yaylası',
        description:
          'Kalabalıktan uzak, temiz dağ havası ve doğal kaynak sularıyla Tosya’nın gizli kalmış yayla rotası.',
        imageUrl: 'https://placehold.co/1080x720/0f3b2e/ffffff.png?text=Seki+Yaylasi+%26+Yesil+Gol',
        city: 'Tosya',
        latitude: 41.1021,
        longitude: 34.1284,
        businessName: 'Seki Yaylası',
        category: 'Yayla & Doğa',
        address: 'Seki Köyü Yaylası, Tosya / Kastamonu',
        workingHours: '24 Saat Açık',
        entryFee: 'Ücretsiz',
        priceLevel: 'free',
        isHiddenGem: true,
        averageRating: 4.9,
        ratingCount: 27,
      },
      {
        name: 'Tarihi Tosya Çarşısı & Maruf Camii',
        description:
          'El emeği bıçakçılık, bakırcılık, dokuma ve meşhur Tosya pirinci dükkanlarının bulunduğu tarihi çarşı.',
        imageUrl: 'https://placehold.co/1080x720/3b2414/ffffff.png?text=Tarihi+Tosya+Carsisi',
        city: 'Tosya',
        latitude: 41.0155,
        longitude: 34.0401,
        businessName: 'Tarihi Tosya Çarşısı',
        category: 'Kültür & Alışveriş',
        address: 'Çarşı Merkez, Tosya / Kastamonu',
        workingHours: '08:30 - 19:30',
        entryFee: 'Ücretsiz',
        priceLevel: 'free',
        isHiddenGem: false,
        averageRating: 4.5,
        ratingCount: 22,
      },
      {
        name: 'Ilgaz Dağı Milli Parkı — Tosya Rotası',
        description:
          'Köknar ve sarıçam ormanları içinde trekking, fotoğrafçılık ve kış sporları için eşsiz doğa parkuru.',
        imageUrl: 'https://placehold.co/1080x720/14304d/ffffff.png?text=Ilgaz+Dagi+Tosya',
        city: 'Tosya',
        latitude: 41.0844,
        longitude: 33.8615,
        businessName: 'Ilgaz Milli Parkı',
        category: 'Doğa & Yürüyüş',
        address: 'Ilgaz Geçidi Tosya Yakası, Kastamonu',
        workingHours: '07:00 - 20:00',
        entryFee: '30 ₺',
        priceLevel: 'budget',
        isHiddenGem: true,
        averageRating: 4.9,
        ratingCount: 41,
      },
    ];

    let addedPlaces = 0;
    for (const p of placesData) {
      const exists = await placeRepo.findOne({ where: { name: p.name! } });
      if (!exists) {
        await placeRepo.save(
          placeRepo.create({
            ...p,
            userId: ownerId,
            images: p.imageUrl ? [p.imageUrl] : [],
            likes: [ownerId],
            commentCount: 2,
          }),
        );
        addedPlaces++;
      }
    }
    console.log(`✔ Tosya turistik yerleri hazır (+${addedPlaces} yeni).`);

    // 4. Tosya İndirim Kampanyaları
    const now = new Date();
    const in30Days = new Date(now.getTime() + 30 * 86400000);
    const campaignsData = [
      {
        title: 'Tosya Sarıkılçık Pirinci — %15 İndirim',
        description:
          'Yeni mahsul coğrafi işaretli Tosya Sarıkılçık pirincinde Civarımda kullanıcılarına özel %15 indirim kodu!',
        discountRate: '%15',
        maxClaims: 150,
        currentClaims: 38,
      },
      {
        title: 'Tosya Meydan Kahve & Tatlı — %20 İndirim',
        description:
          'Çarşı yürüyüşünden sonra Türk kahvesi ve ev yapımı tatlılarda Civarımda’ya özel %20 indirim.',
        discountRate: '%20',
        maxClaims: 100,
        currentClaims: 29,
      },
      {
        title: 'Yöresel Etli Ekmek & Pide — %15 Fırsat',
        description:
          'Tosya merkez şubemizde hafta içi tüm pide ve etli ekmek çeşitlerinde %15 indirim.',
        discountRate: '%15',
        maxClaims: 120,
        currentClaims: 19,
      },
    ];

    let addedCampaigns = 0;
    for (const c of campaignsData) {
      const exists = await campaignRepo.findOne({ where: { title: c.title } });
      if (!exists) {
        await campaignRepo.save(
          campaignRepo.create({
            userId: tosyaBiz.id,
            title: c.title,
            description: c.description,
            imageUrl: null,
            city: 'Tosya',
            latitude: 41.0155,
            longitude: 34.0401,
            businessName: 'Tosya Yöresel Lezzetler',
            discountRate: c.discountRate,
            maxClaims: c.maxClaims,
            currentClaims: c.currentClaims,
            startDate: now,
            endDate: in30Days,
            hasCode: true,
            likes: [ownerId],
            commentCount: 1,
          }),
        );
        addedCampaigns++;
      }
    }
    console.log(`✔ Tosya indirim kampanyaları hazır (+${addedCampaigns} yeni).`);

    // 5. Tosya Bölgesel Haberler & Duyurular
    const newsData = [
      {
        title: 'Dipsizgöl Tabiat Parkı Hafta Sonu Doğa Yürüyüşü',
        summary: 'Tosya Dipsizgöl çevresindeki yeni yürüyüş parkuru ve seyir terası ziyaretçilere açıldı.',
        content:
          'Tosya ilçesinin en gözde doğa noktalarından Dipsizgöl Tabiat Parkı’nda yenilenen yürüyüş yolları ve piknik alanları hafta sonu ziyaretçilerini bekliyor.',
        category: NewsCategory.NEWS,
        scope: NewsScope.REGIONAL,
        city: 'Tosya',
        isPinned: true,
      },
      {
        title: 'Tosya Halk Pazarı Esnaf İndirim Günleri',
        summary: 'Her Perşembe Tosya merkezde kurulan halk pazarında yerel üreticilerden taze ürün fırsatları.',
        content:
          'Tosya merkezde her hafta düzenlenen halk pazarında yöresel pirinç, sebze ve el emeği ürünlerde esnaf indirimleri uygulanıyor.',
        category: NewsCategory.ANNOUNCEMENT,
        scope: NewsScope.REGIONAL,
        city: 'Tosya',
        isPinned: false,
      },
      {
        title: 'Kastamonu - Tosya Çevre Yolu Bakım Bilgilendirmesi',
        summary: 'Ilgaz geçişi ve Tosya bağlantı yollarında sabah saatlerinde kontrollü trafik akışı sağlanmaktadır.',
        content:
          'Sürücülerin Tosya - Kastamonu güzergahında yol bakım işaretlerine dikkat etmeleri önemle duyurulur.',
        category: NewsCategory.ANNOUNCEMENT,
        scope: NewsScope.REGIONAL,
        city: 'Tosya',
        isPinned: false,
      },
    ];

    let addedNews = 0;
    for (const n of newsData) {
      const exists = await newsRepo.findOne({ where: { title: n.title } });
      if (!exists) {
        await newsRepo.save(
          newsRepo.create({
            ...n,
            publishedAt: now,
            isActive: true,
            isAutoFetched: false,
            publishedBy: ownerId,
          }),
        );
        addedNews++;
      }
    }
    console.log(`✔ Tosya bölgesel haberler hazır (+${addedNews} yeni).`);

    // 6. Tosya Bölgesel İtiraflar / Yerel Paylaşımlar
    const confessionsData = [
      "Tosya'ya yeni taşındım, Dipsizgöl'e hafta içi sabah gitmek gerçekten huzur veriyor.",
      "Çarşıdaki eski fırının simidi sabah 8'de sıcak çıkıyor, mutlaka deneyin.",
      "Seki Yaylası'nda akşam serinliği çok güzel, yanınıza mutlaka hırka alın.",
    ];

    let addedConfessions = 0;
    for (const text of confessionsData) {
      const exists = await confessionRepo.findOne({ where: { text } });
      if (!exists) {
        const authorHash = crypto
          .createHash('sha256')
          .update(`${ownerId}:${text}`)
          .digest('hex')
          .slice(0, 32);
        await confessionRepo.save(
          confessionRepo.create({
            userId: ownerId,
            authorHash,
            text,
            city: 'Tosya',
            latitude: 41.0155,
            longitude: 34.0401,
            likes: [tosyaBiz.id],
            commentCount: 0,
            status: ConfessionStatus.ACTIVE,
          }),
        );
        addedConfessions++;
      }
    }
    console.log(`✔ Tosya itirafları hazır (+${addedConfessions} yeni).`);

    // 7. Örnek Gönderiler (Akış boş görünmesin)
    const postsData = [
      'Tosya Dipsizgöl Tabiat Parkı bugün harika! Şehir stresinden uzaklaşmak isteyenlere tavsiye edilir.',
      'Tosya merkezde Civarımda indirim kodlarıyla yerel esnaftan %15-%20 avantajlı alışveriş yapabilirsiniz.',
    ];
    let addedPosts = 0;
    for (const caption of postsData) {
      const exists = await postRepo.findOne({ where: { caption } });
      if (!exists) {
        await postRepo.save(
          postRepo.create({
            userId: ownerId,
            caption,
            likes: [tosyaBiz.id],
            visibility: PostVisibility.PUBLIC,
          }),
        );
        addedPosts++;
      }
    }
    console.log(`✔ Tosya akış gönderileri hazır (+${addedPosts} yeni).`);
    console.log('\n🎉 Tosya verileri Aiven veritabanına başarıyla eklendi!');
  } finally {
    await dataSource.destroy();
  }
}

run().catch((err) => {
  console.error('Tosya seed hatası:', err);
  process.exit(1);
});
