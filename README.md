# Evre

Döngü takibi. Veriler telefonda (IndexedDB) durur. Sunucuya giden her şey (yedek, partner paylaşımı, uyarılar) önce telefonda şifrelenir, sunucu içeriği açamaz.

## Dosyalar

| Dosya | Ne yapar |
|---|---|
| `core.js` | Tahmin motoru. Arayüzden bağımsız, testli. |
| `db.js` | Cihaz içi kayıt, yedek alma ve yükleme |
| `app.js` | Ekranlar: kurulum, Bugün, Takvim, Ayarlar |
| `styles.css` | Tasarımdaki renkler ve bileşenler |
| `sw.js` | İnternetsiz açılma, bildirim metni ve simge rozeti |
| `notify.js`, `config.js` | Bildirim aboneliği ve sunucu adresi |
| `changelog.js` | Sürüm notları: uygulama içi Yenilikler ve güncelleme bildirimi |
| `cloud.js` | Şifreli bulut yedeği (PBKDF2 + AES-GCM) |
| `seal.js` | ChaCha20-Poly1305, saf JS (uygulama ve widget ortak) |
| `biz.js` | Partner paylaşımı ve notlar |
| `widget-template.js` | Scriptable widget betiği şablonu |
| `alerts.js` | Zamanlanmış şifreli uyarılar (regl yaklaşıyor, başladı, gecikti) |
| `worker/` | Bildirim sunucusu (Cloudflare Worker, cron, Web Push) |
| `test/` | Tahmin motoru, belirti örüntüsü, şifreleme ve uyarı testleri |

## Bilgisayarda çalıştırma

```
python3 -m http.server 8765
```
Sonra tarayıcıda `http://localhost:8765` adresini aç.

Testler için: `npm test` (Node 20 ya da üstü).

## Adres

https://umutcan11.github.io/evre/ (GitHub Pages, main dalı, kök klasör). Her push'ta kendiliğinden güncellenir.

## Telefona kurma

Service worker ve "Ana Ekrana Ekle" için HTTPS gerekir. En kolayı Cloudflare Pages:
1. Bu klasörü bir GitHub deposuna koy.
2. Cloudflare Pages'de yeni proje aç ve depoyu bağla. Build komutu boş, çıktı klasörü `/`.
3. Verilen adresi iPhone'da Safari ile aç. Paylaş > Ana Ekrana Ekle.

Yeni sürüm yayınlarken `sw.js` içindeki `VERSION` değerini artır, yoksa telefon eski dosyaları kullanmaya devam eder.

## Tahmin nasıl çalışıyor

- Son 6 geçerli döngünün **medyanı** alınır. Tek bir uç değer sonucu kaydırmaz.
- Az veride medyan nüfus ortalamasına doğru büzülür (normal-normal model). Ön bilgi: ortalama 29,3 gün, kişiler arası sapma 4,5 gün, kişi içi sapma 3 gün (Bull ve ark. 2019: döngülerin yayılımı yaklaşık 5,5 gün, kişi başına değişim ortalaması 2,9 gün). Kullanıcı tipik döngüsünü girdiyse ön ortalama o olur, sapması 3 gün. Kişinin kendi sapması 1 sanal gözlemle 3 güne doğru düzeltilir.
- Aralık %80 öngörü aralığıdır: ±⌈1,28·√(σ² + ortalamanın belirsizliği) − 0,5⌉ gün, en az 1, en fazla 10.
- Geriye dönük sınama: her geçmiş döngünün başında o güne kadarki veriyle ne tahmin edileceği hesaplanır. En az 3 döngülük veriyle yapılmış 6 ya da daha fazla tahmin varsa aralık bunların son 24'ünün mutlak hatalarının %80'lik diliminden kurulur (⌈0,8·m⌉. küçük hata). Sapma son 12 döngüden, merkez son 6 döngüden hesaplanır.
- 0.10.1 öncesi son 8 hata ve ⌈0,8·(m+1)⌉ kullanılıyordu. m ≤ 8 için bu hep en büyük hataydı. 40'ar sanal kadınla 30 döngülük simülasyonda (sapma 1-4 gün) uzun vadede aralık %89-96 kapsıyor ve kayıt arttıkça genişliyordu. Yeni kuralla uzun vadeli ortalama genişlik sapma 1, 2, 3, 4 gün için ±2,1 / ±3,9 / ±5,8 / ±6,9 günden ±1,5 / ±2,9 / ±4,3 / ±5,4 güne indi, kapsama %80-87 (0.12.1'de düzeltilmiş simülasyonla).
- Medyandan 7 günden (ya da 3 MAD'den) fazla sapan döngü hesaba katılmaz. Medyanın 1,7 katından uzunsa "kayıt unutulmuş olabilir" diye sorulur (Li ve ark., 2021). Kullanıcı onaylarsa hesaba katılır.
- 3'ten az döngü varken ölçü en kısa döngüdür (21-38 gün aralığına çekilir). Ondan 1,8 kat ve en az 45 gün uzun döngü "kayıt unutulmuş olabilir" sayılır. 0.12.0 öncesi bu durumda her döngü kabul ediliyordu.
- 15 günden kısa döngü çift giriş sayılır.
- Yumurtlama = sonraki regl − luteal süre (varsayılan 13 gün, Bull ve ark. 2019 ortalaması 12,4). Sapması σ = √(sonraki regl sapması² + 2²). 2 gün: Henry ve ark. 2024 (53 kadın, 676 döngü) toplam luteal varyansı 4,3 gün². 0.12.0 öncesi 2,5 idi ve aralık ile sapma birim karıştırılarak toplanıyordu.
- Doğurgan günler (0.12.0): Wilcox ve ark. 1995'e göre doğurgan günler yumurtlamadan önceki 5 gün ve yumurtlama günü. Bir günün doğurgan olma ihtimali P(d) = Φ((d + 5,5 − μ)/σ) − Φ((d − 0,5 − μ)/σ). %50 ve üstü "yüksek", %5 ve üstü "olası". Ana ekranda bugünün ihtimali yazar.
- 0.12.0 öncesi pencere hep 7 gündü (yumurtlama −5 … +1). Aşağıdaki simülasyonda doğurgan günlerin %24-48'i pencere dışında kalıyordu.
- Gelecek döngülerin aralığı her döngüde genişler: k. döngünün sonu için σ² = σ(şimdiki)² + (k + 1)·σ(döngü)².
- "Tahmin isabeti" o gün ekranda gösterilen aralıkla ölçülür (kaydırma ve geçmiş hatalardan kurulan aralık dahil). 0.12.0 öncesi kalibrasyonsuz model aralığıyla ölçülüyordu.
- Güven: 6+ döngü ve sapma ≤2 ise yüksek, 3+ döngü ve sapma ≤4 ise orta, diğer durumlarda düşük. Sadece takvime dayalı yumurtlama tahmini her zaman düşük güvenlidir.

## Akıntı ile doruk gün

- Akıntı skorları: 0 kuru, 1 yapışkan, 2 kremsi, 3 yumurta akı gibi.
- Doruk gün: yumurta akı kıvamının görüldüğü son gün. Sonraki 5 gün içinde daha düşük skorlu 3 kayıt gelince doğrulanır (Billings "doruk + 3").
- Doruk gün yumurtlamaya yakındır ama aynı gün değildir: LH ölçümüyle karşılaştırmada ±1 gün içinde %58, ±2 gün içinde %84. Yumurtlama aralığı standart seviyede ±2, dar seviyede ±1 gün. Bu farka uyan normal dağılımın sapması yaklaşık 1,8 gün.
- Sonraki regl (0.12.1): takvim, doruğun ön bilgisidir. Model: t (sonraki reglin takvimden sapması) = ε_F + ε_w, y (doruğun takvimin beklediği yumurtlamadan sapması) = −b + ε_F + δ. ε_F folikül sapması, ağır kuyruklu: %80 N(0, σ_F²) + %18 N(0, en az 7²) + %2 N(0, 30²). ε_w kişi içi luteal oynama (1,2 gün), b kişinin luteal ortalamasının bilinmeyen kısmı, δ doruk-yumurtlama farkı (1,8 gün). Her bileşende koşullu normal, karışım gün ızgarasında hesaplanır. En olası gün dağılımın tepesi, aralık ortadaki %80 (dar seviyede %60). Gecikmede aynı dağılım bugünden itibaren yeniden normalleştirilir.
- Doruk takvimle uyumluysa ikisi birleşir. Takvimden çok uzaksa (gecikmiş yumurtlama) tahmin doruğu izler. 0.12.0'daki basit ters varyans birleşimi 29 günlük düzenli döngüde 25. gündeki doruktan sonra regli 31. güne, yani doruktan 6 gün sonraya koyuyordu. 0.12.0 öncesi takvim hiç kullanılmıyordu ve aralık 1,28 yerine 1 sapmayla kuruluyordu.
- Doğurgan dönem (Billings): akıntı değişince (yapışkan dahil) ya da doruktan 7 gün önce açılır, doruktan sonraki 3. günün sonunda kapanır. Yüksek kademe doruk −5 … doruk. 0.12.0 öncesi doruk + 1'de kapanıyordu.
- İki döngüde doruk gün doğrulanınca luteal süre kişisel değere geçer.

Simülasyon (0.12.1, 60 sanal kadın, 14-26. döngüler). Döngü folikül + luteal evre olarak ayrı üretildi (Henry ve ark. 2024: döngü farklarının çoğu folikül evresinden). Üç varsayım denendi: A) luteal evre döngü uzunluğuna eklenir, B) folikül evresi luteal oynamayı telafi eder, C) A'ya ek olarak döngülerin %12'sinde yumurtlama 5-12 gün gecikir. Değerler varsayımların aralığı.

| | 0.11.0 | 0.12.0 | 0.12.1 |
|---|---|---|---|
| Takvimle doğurgan günlerden pencere dışında kalan | %24-48 | %0,2-3,2 | %0,2-3,2 |
| Takvimle olası pencere / yüksek kademe | 7 gün | 17-22 / 2-6 gün | 17-22 / 2-6 gün |
| Yüksek kademedeki günlerin gerçekten doğurgan olanı | | %47-68 | %47-68 |
| Takvimle yumurtlama ± tuttu (hedef %80) | | %82-95 | %82-95 |
| Doruk + 3. günde regl aralığı tuttu (hedef %80) | %62-71 | %72-79 | %78-85 |
| Doruk + 3. günde ortalama hata | 2,0-2,5 gün | 1,6-2,1 gün | 1,7-2,1 gün |
| Gecikmeli döngülerde regl aralığı tuttu (C) | %65-69 | %41-69 | %73-84 |
| Doruk + 3. günde yumurtlama ± tuttu | %55-60 | %81-85 | %81-85 |
| Dorukla doğurgan günlerden pencere dışında kalan | %19-21 | %5-6 | %5-6 |

Dorukta kalan %5-6, doruğun yumurtlamadan 4 günden fazla saptığı döngülerden geliyor. Simülasyonda bu oran %8 alındı, gerçekte daha düşük olabilir.

Simülasyon notu (0.12.1): 0.12.0'a kadarki simülasyonlarda rastgele sayı üreticisi (seed × 1103515245 + 12345) mod 2³¹ JavaScript'te 2⁵³'ü aşıp hassasiyet kaybediyordu ve 10.466 sayıda bir tekrarlıyordu. Bu sayfadaki bütün tablolar mulberry32 üreticisiyle (periyot 2³²) yeniden hesaplandı. Sonuçların yönü değişmedi, yüzdeler birkaç puan oynadı. Ayrıca 30.000 rastgele ve uç veriyle tahmin motoru zorlandı: çökme ya da geçersiz sayı yok.

## Bildirim sunucusu

Adres: https://evre-bildirim.utkun.workers.dev

Sunucu sadece push aboneliğini, saat dilimini, hatırlatma saatlerini ve "bugün kayıt girildi mi" bilgisini tutar.
Bildirim metnini telefondaki service worker yazar. Kurulum:

1. Cloudflare panelinde Storage & databases > Workers KV > "evre-bildirim" adlı KV oluştur, kimliğini `worker/wrangler.toml` içine yaz.
2. Workers & Pages > Create > Import a repository > bu repo. Root directory `worker`, deploy komutu `npx wrangler deploy`.
3. Worker adresini `config.js` içindeki `API_BASE`'e yaz.

Testler: `cd worker && npm install && npm test`

## Sonraki adımlar

1. Partner paylaşımı (uçtan uca şifreli, kapalı başlar)

## Belirtiler

- 10 belirti, şiddet 1 hafif, 2 orta, 3 şiddetli. "Belirti yok" boş kayıt olarak saklanır ve gözlem sayılır. Hiç işaretlenmemiş gün gözlem sayılmaz.
- Örüntü kuralı DRSP'nin (Endicott ve ark. 2006) mantığına dayanır: reglden önceki 5 günün ortalaması döngünün 6-10. günlerinin ortalamasından ölçek aralığının en az %30'u (0,9 puan) yüksekse o döngüde "arttı" sayılır. Aynı karşılaştırma regl günleri (1-3) için de yapılır.
- Her pencerede en az 3 gün gözlem gerekir. En az 2 döngü ve değerlendirilen döngülerin yarısından fazlası tutarsa örüntü gösterilir. Teşhis koymaz.

## Uyarı bildirimleri

- Reglden 2 gün önce ve beklenen aralığın bittiği günün ertesi, yerel saatle 10:00.
- Paylaşım açıksa ve tahmin paylaşılıyorsa aynı uyarılar partnere de gider. Bugün ya da dün için regl başlangıcı girilince partnere 3 dakika sonra "başladı" gider. Bu sürede geri alınırsa gitmez.
- Metin telefonda AES-GCM ile şifrelenir. Anahtar SHA-256("evre-uyari:" + anahtar) ile türetilir. Kendi uyarıların cihaza özel anahtarla, partner uyarıları kanal anahtarıyla. Sunucu sadece gönderme anını görür.

## Bildirim biçimi

- Service worker 0.9.0 ve sonrası (sunucuya `swv` 900+ bildirir) iOS 18.4'ün bildirime dayalı (declarative) biçimini alır: `{ web_push: 8030, notification: { title, body, navigate, data }, mutable: true }`. iPhone bildirimi service worker'ı beklemeden gösterir. `mutable` sayesinde service worker yine çalışır: durum satırını ekler, şifreli uyarının metnini açar ve bildirimi değiştirir. Yetişemezse sunucunun yedek metni görünür.
- Daha eski service worker'lar eski biçimi alır (metni service worker yazar).
- Her gönderim `dl:<id>` anahtarına zamanı, türü ve push servisinin yanıtıyla kaydedilir. Uygulamada Ayarlar > Bildirimler > Son bildirimler.
- Uygulama günde bir ve service worker sürümü değişince aboneliğini yeniden kaydeder.

## Partner görünümü (0.10.0)

- Paylaşım kapsamı 2: şifreli özet son 400 günün regl ve günlük kayıtlarını da taşır (`hist`). Partner Takvim'i aynı görünümleri salt okunur çizer: sahibin verisi çizim sırasında geçici olarak yerine konur (`withOwnerData`).
- Daha dar kapsamla açılmış paylaşımlar sahibi yeni kapsamı onaylayana kadar eski kapsamda kalır.
- Partnere ek uyarılar: doğurgan olabilecek günlerin başlangıcı (sabah 10, yüksek ihtimalli günlerle birlikte), yumurtlama doğrulandı (1 dakika sonra), bugün şiddetli işaretlenen belirti (2 dakika sonra, bu sürede düşürülürse gitmez). Kapatılınca sunucu partnere içeriksiz bir "kapatıldı" bildirimi gönderir.
- Hazır durumlar not olarak saklanır. Bildirim metni kanal anahtarından türetilen AES anahtarıyla şifrelenir, sunucu açamaz.

## Olası doruk

Döngüde 3 puan (yumurta akı) yoksa, döngünün en erken 9. gününden itibaren 2 puanlı (kremsi) son gün olası doruktur. Aynı "doruk + 3" kuralıyla doğrulanır. Yumurtlama aralığı ve doruk tahmininin sapması 1 gün geniş, doğurgan dönem 1 gün geç kapanır. Kişisel luteal süre hesabına katılmaz.

## Gecikme ve sistematik sapma (0.11.0)

- **Hep geç / hep erken:** Olgun geçmiş tahminlerin (en az 3 döngülük veriyle) son 12 hatasına işaret testi uygulanır. Sıfır olmayan hatalardan en az 5'i varsa ve çift yönlü p < 0,05 ise tahmin hataların ortancası kadar (en fazla ±5 gün) kaydırılır. Aralık, kaydırılmış hatalardan kurulur.
- **Gecikince:** En olası gün geçtiyse başlangıç günü dağılımı bugünden öncesi atılarak yeniden normalleştirilir. Dağılım: (1 − λ) × [%90 normal + %10 geniş] + λ × kişinin kendi hatalarının çekirdek yoğunluk kestirimi, λ = m/(m+8).
- **Aralık seviyesi:** standart %80 (z 1,28), dar %60 (z 0,84).

Simülasyon (40 sanal kadın, 12-29. döngüler, `standart`, 0.12.1'de düzeltilmiş üreticiyle):

| Senaryo | Ort. hata önce | Ort. hata sonra | Kaydırılan tahmin | Gecikmede güncel tahminin tutma oranı |
|---|---|---|---|---|
| Durağan, sapma 2 gün | 1,82 | 1,82 | %0 | %89 |
| Durağan, sapma 3 gün | 2,59 | 2,60 | %0 | %91 |
| Döngüler +0,5 gün/döngü uzuyor | 1,92 | 1,02 | %91 | %97 |
| 15. döngüden sonra +5 gün basamak | 2,03 | 2,08 | %11 | %78 |
| Döngülerin %15'i +6 gün uzun (sağa çarpık) | 1,99 | 1,99 | %1 | %78 |

## Yedek dosyası (0.12.0)

İndirilen yedek dosyası şifresizdir. Paylaşım, widget ve partner kanallarının anahtarları bu dosyaya girmez. Bulut yedeği yedek koduyla şifrelendiği için anahtarları taşır. Anahtarsız bir dosya geri yüklenince bu cihazdaki paylaşım silinmez.

## Kayıt bildirimleri ve bildirim paneli (0.13.0)

- Paylaşım açıkken sahibin girdiği her gün kaydı (kanama, akıntı, belirti, temizleme) ve regl kaydı (bitiş, düzeltme, silme, geçmişe eklenen başlangıç) partnere bildirim olarak gider. Bugünkü ya da dünkü başlangıç için ayrı "regl başladı" bildirimi var.
- Bildirim değişiklikten 2 dakika sonra gider. Bu sürede aynı güne yapılan dokunuşlar tek bildirimde toplanır. Kayıt ilk haline dönerse (geri alma) bildirim gitmez. Metin gönderilirken telefondaki güncel kayıttan yazılır ve paylaşım anahtarıyla şifrelenir.
- Kayıt bildirimleri açıkken ayrı "şiddetli belirti" bildirimi gönderilmez, kayıt bildirimi onu da yazar. Sahibi Biz sekmesinden kapatabilir.
- Sunucuya en fazla 12 uyarı gider, en yakın zamanlılar kalır.
- Bildirimler paneli (zil, `#/bildirimler`): service worker gösterdiği her bildirimi ayrı bir veritabanına (`evre-inbox`, son 300) yazar. iOS'un hazırladığı bildirime dayalı push'lar da yazılır. Liste telefonda kalır, yedeğe girmez.
