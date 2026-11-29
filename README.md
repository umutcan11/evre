# Evre 0.1

Döngü takibi. Veriler sadece telefonda (IndexedDB) durur, hiçbir sunucuya gitmez.

## Dosyalar

| Dosya | Ne yapar |
|---|---|
| `core.js` | Tahmin motoru. Arayüzden bağımsız, testli. |
| `db.js` | Cihaz içi kayıt, yedek alma ve yükleme |
| `app.js` | Ekranlar: kurulum, Bugün, Takvim, Ayarlar |
| `styles.css` | Tasarımdaki renkler ve bileşenler |
| `sw.js` | Uygulamanın internetsiz açılması |
| `test/core.test.mjs` | Tahmin motoru testleri |

## Bilgisayarda çalıştırma

```
python3 -m http.server 8765
```
Sonra tarayıcıda `http://localhost:8765` adresini aç.

Testler için: `npm test` (Node 20 ya da üstü).

## Telefona kurma

Service worker ve "Ana Ekrana Ekle" için HTTPS gerekir. En kolayı Cloudflare Pages:
1. Bu klasörü bir GitHub deposuna koy.
2. Cloudflare Pages'de yeni proje aç ve depoyu bağla. Build komutu boş, çıktı klasörü `/`.
3. Verilen adresi iPhone'da Safari ile aç. Paylaş > Ana Ekrana Ekle.

Yeni sürüm yayınlarken `sw.js` içindeki `VERSION` değerini artır, yoksa telefon eski dosyaları kullanmaya devam eder.

## Tahmin nasıl çalışıyor

- Son 6 geçerli döngünün **medyanı** alınır. Tek bir uç değer sonucu kaydırmaz.
- Medyandan 7 günden (ya da 3 MAD'den) fazla sapan döngü hesaba katılmaz. Medyanın 1,7 katından uzunsa "kayıt unutulmuş olabilir" diye sorulur (Li ve ark., 2021). Kullanıcı onaylarsa hesaba katılır.
- 15 günden kısa döngü çift giriş sayılır.
- Aralığın yarı genişliği döngülerin standart sapmasıdır (en az 1, en fazla 7 gün). 3'ten az döngü varsa ±3, hiç yoksa ±4.
- Yumurtlama = sonraki regl − luteal süre (varsayılan 13 gün, Bull ve ark. 2019 ortalaması 12,4). Belirsizliğine luteal sürenin kendi sapması da (2,5 gün) eklenir.
- Doğurgan pencere = yumurtlamadan 5 gün önce ile 1 gün sonrası.
- Güven: 6+ döngü ve sapma ≤2 ise yüksek, 3+ döngü ve sapma ≤4 ise orta, diğer durumlarda düşük. Sadece takvime dayalı yumurtlama tahmini her zaman düşük güvenlidir.

## Sonraki adımlar

1. Günlük kayıt: sıcaklık, LH, akıntı, belirtiler
2. Sıcaklıkla yumurtlama doğrulama ve kişisel luteal süre
3. Partner paylaşımı (uçtan uca şifreli, kapalı başlar)
