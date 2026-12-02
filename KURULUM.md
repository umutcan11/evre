# Evre kurulum rehberi

Evre bir web uygulamasıdır. App Store'dan inen bir dosyası yoktur. iPhone'da Safari'den ana ekrana eklenerek kurulur. Bu paket iki şey için:

1. Uygulamayı telefona kurmak (kod gerekmez).
2. Kodun tamamıyla kendi sunucunda çalıştırmak ya da kendin geliştirmek.

## 1. Telefona kurulum

Gereken: iOS 16.4 veya üstü. Bildirimler sadece ana ekrandan açılan uygulamada çalışır.

1. iPhone'da **Safari** ile `https://umutcan11.github.io/evre/` adresini aç.
2. Paylaş düğmesine bas, **Ana Ekrana Ekle**'yi seç.
3. Ana ekrandaki **Evre** simgesinden aç. Bundan sonra hep buradan aç. Safari'de açılan sayfa ile ana ekrandaki uygulamanın verileri ayrıdır.
4. İlk açılışta son regl tarihini gir.
5. **Ayarlar > Bildirimler**'i aç, izin ver, **Deneme**'ye bas. Birkaç saniye içinde bildirim gelmeli.
6. **Ayarlar > Bildirimler > Son bildirimler** sunucunun ne gönderdiğini ve Apple'ın teslim alıp almadığını gösterir.

### Partner olarak bağlanmak

1. Paylaşımı yapan kişi kendi telefonunda ana ekrandaki "Partnerinle paylaşmak ister misin?" kartından **Paylaş**'a basar, sonra **Daveti gönder** ile bağlantıyı yollar.
2. Partner önce yukarıdaki 1-3. adımlarla Evre'yi kendi ana ekranına ekler.
3. Ana ekrandaki Evre'yi açar, ilk ekranda **Partnerimin paylaşımını görmek istiyorum**'u seçer ve davet bağlantısını yapıştırır.
4. Partner de **Ayarlar > Bildirimler**'i açar. Not, hazır durum ve regl bildirimleri böyle gelir.

Davet bağlantısını Safari'de açıp orada katılırsan, ana ekrana sonradan eklediğin uygulama bunu bilmez. Bağlantıyı uygulamanın içinden yapıştır.

### Widget

1. App Store'dan ücretsiz **Scriptable**'ı indir.
2. Evre'de **Ayarlar > Widget > Widget betiğini kopyala**.
3. Scriptable'da + ile yeni betik aç, yapıştır, adını "Evre" koy.
4. Ana ekrana ya da kilit ekranına Scriptable widget'ı ekle, düzenle, Script olarak Evre'yi seç. Parametreye `sade` yazarsan sadece döngü günü görünür.

### Yedek

**Ayarlar > Bulut yedeği** 16 karakterlik bir kod verir. Veriler telefonda bu kodla şifrelenip sunucuya gider. Kod kaybolursa yedek açılamaz. Yeni telefonda ilk ekrandaki **Yedeğim var, geri yükle** ile açılır.

## 2. Kendi sunucunda çalıştırma

Gereken: GitHub hesabı, Cloudflare hesabı (ücretsiz plan yeter), Node.js 20 veya üstü.

### Uygulama (GitHub Pages)

1. Bu klasörün içeriğini kendi GitHub repona yükle.
2. Repo **Settings > Pages**: Source "Deploy from a branch", Branch `main`, klasör `/ (root)`.
3. Birkaç dakika sonra `https://<kullanıcı-adın>.github.io/<repo-adı>/` adresinde açılır.

### Bildirim, yedek ve paylaşım sunucusu (Cloudflare Worker)

```sh
cd worker
npm install
npx wrangler login
npx wrangler kv namespace create EVRE_KV
```

Son komutun verdiği `id`'yi `worker/wrangler.toml` içindeki `[[kv_namespaces]]` bölümüne yaz. Sonra şu üç adresi kendi adresinle değiştir:

| Dosya | Satır | Ne olacak |
|---|---|---|
| `worker/src/index.js` | `SUBJECT` | Uygulamanın adresi, örn. `https://<kullanıcı-adın>.github.io/<repo-adı>/` |
| `worker/src/index.js` | `ORIGINS` | Uygulamanın kökü, örn. `https://<kullanıcı-adın>.github.io` |
| `worker/src/index.js` | `APP_URL` | `SUBJECT` ile aynı |

```sh
npx wrangler deploy
```

Komut worker'ın adresini yazar (`https://evre-bildirim.<hesap>.workers.dev`). Bu adresi kök klasördeki `config.js` içindeki `API_BASE`'e yaz ve uygulamayı yeniden yükle.

- VAPID anahtarları ilk istekte kendiliğinden üretilir ve KV'de saklanır. Elle bir şey yapman gerekmez.
- Hatırlatma ve uyarılar için cron her 5 dakikada bir çalışır (`wrangler.toml` içindeki `crons`).
- İstersen Cloudflare panelinde **Workers > Settings > Builds** ile GitHub reposunu bağla, kök klasör `worker` olsun. Böylece her `git push`'ta kendiliğinden yayınlanır.

### Testler

```sh
node --test test/*.test.mjs
cd worker && npm install && node --test test/*.test.mjs
```

### Yeni sürüm çıkarmak

1. `changelog.js`'te `VERSION`'ı artır, `CHANGES` listesinin başına yeni maddeyi ekle. `notify: true` ise worker yayınlandıktan sonraki ilk cron'da tüm abonelere "Evre güncellendi" bildirimi gider.
2. `sw.js`'teki `VERSION`'ı aynı sürüme çek. Telefonlar yeni dosyaları bu sayede alır.

## Gizlilik

- Döngü verisi telefonda (IndexedDB) durur.
- Sunucuya giden her şey (yedek, partner özeti, notlar, uyarı metinleri) önce telefonda şifrelenir. Sunucu içeriği açamaz.
- Paylaşımı açan kişi istediği an kapatabilir. Kapatınca sunucudaki her şey silinir.

Ayrıntılı yöntem ve kaynaklar `README.md` içinde.
