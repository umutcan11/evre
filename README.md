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
- 0.10.1 öncesi son 8 hata ve ⌈0,8·(m+1)⌉ kullanılıyordu. m ≤ 8 için bu hep en büyük hataydı. 40'ar sanal kadınla 30 döngülük simülasyonda (sapma 1-4 gün) uzun vadede aralık %90-95 kapsıyor ve kayıt arttıkça genişliyordu. Yeni kuralla uzun vadeli ortalama genişlik sapma 1, 2, 3, 4 gün için ±1,9 / ±3,8 / ±5,5 / ±6,9 günden ±1,4 / ±2,8 / ±4,3 / ±5,3 güne indi, kapsama %78-88.
- Medyandan 7 günden (ya da 3 MAD'den) fazla sapan döngü hesaba katılmaz. Medyanın 1,7 katından uzunsa "kayıt unutulmuş olabilir" diye sorulur (Li ve ark., 2021). Kullanıcı onaylarsa hesaba katılır.
- 3'ten az döngü varken ölçü en kısa döngüdür (21-38 gün aralığına çekilir). Ondan 1,8 kat ve en az 45 gün uzun döngü "kayıt unutulmuş olabilir" sayılır. 0.12.0 öncesi bu durumda her döngü kabul ediliyordu.
- 15 günden kısa döngü çift giriş sayılır.
- Yumurtlama = sonraki regl − luteal süre (varsayılan 13 gün, Bull ve ark. 2019 ortalaması 12,4). Sapması σ = √(sonraki regl sapması² + 2²). 2 gün: Henry ve ark. 2024 (53 kadın, 676 döngü) toplam luteal varyansı 4,3 gün². 0.12.0 öncesi 2,5 idi ve aralık ile sapma birim karıştırılarak toplanıyordu.
- Doğurgan günler (0.12.0): Wilcox ve ark. 1995'e göre doğurgan günler yumurtlamadan önceki 5 gün ve yumurtlama günü. Bir günün doğurgan olma ihtimali P(d) = Φ((d + 5,5 − μ)/σ) − Φ((d − 0,5 − μ)/σ). %50 ve üstü "yüksek", %5 ve üstü "olası". Ana ekranda bugünün ihtimali yazar.
- 0.12.0 öncesi pencere hep 7 gündü (yumurtlama −5 … +1). Aşağıdaki simülasyonda doğurgan günlerin %22-48'i pencere dışında kalıyordu.
- Gelecek döngülerin aralığı her döngüde genişler: k. döngünün sonu için σ² = σ(şimdiki)² + (k + 1)·σ(döngü)².
- "Tahmin isabeti" o gün ekranda gösterilen aralıkla ölçülür (kaydırma ve geçmiş hatalardan kurulan aralık dahil). 0.12.0 öncesi kalibrasyonsuz model aralığıyla ölçülüyordu.
- Güven: 6+ döngü ve sapma ≤2 ise yüksek, 3+ döngü ve sapma ≤4 ise orta, diğer durumlarda düşük. Sadece takvime dayalı yumurtlama tahmini her zaman düşük güvenlidir.

## Akıntı ile doruk gün

- Akıntı skorları: 0 kuru, 1 yapışkan, 2 kremsi, 3 yumurta akı gibi.
- Doruk gün: yumurta akı kıvamının görüldüğü son gün. Sonraki 5 gün içinde daha düşük skorlu 3 kayıt gelince doğrulanır (Billings "doruk + 3").
- Doruk gün yumurtlamaya yakındır ama aynı gün değildir: LH ölçümüyle karşılaştırmada ±1 gün içinde %58, ±2 gün içinde %84. Yumurtlama aralığı standart seviyede ±2, dar seviyede ±1 gün. Bu farka uyan normal dağılımın sapması yaklaşık 1,8 gün.
- Sonraki regl: doruk + luteal süre ile takvim tahmini ters varyansla birleştirilir. Doruk tahmininin sapması √(luteal sapma² + 1,8²), luteal 3+ döngüde ölçüldüyse ölçülen sapma × √(1 + 1/n). 0.12.0 öncesi takvim atılıyordu ve aralık 1,28 yerine 1 sapmayla kuruluyordu.
- Doğurgan dönem (Billings): akıntı değişince ya da doruktan 7 gün önce açılır, doruktan sonraki 3. günün sonunda kapanır. Yüksek kademe doruk −5 … doruk. 0.12.0 öncesi doruk + 1'de kapanıyordu.
- İki döngüde doruk gün doğrulanınca luteal süre kişisel değere geçer.

Simülasyon (0.12.0, 60 sanal kadın, 14-26. döngüler). Döngü folikül + luteal evre olarak ayrı üretildi (Henry ve ark. 2024: döngü farklarının çoğu folikül evresinden). İki varsayım denendi: A) luteal evre döngü uzunluğuna eklenir, B) folikül evresi luteal oynamayı telafi eder. Değerler iki varsayımın aralığı.

| | 0.11.0 | 0.12.0 |
|---|---|---|
| Takvimle doğurgan günlerden pencere dışında kalan | %22-48 | %0,2-2,4 |
| Takvimle olası pencere / yüksek kademe | 7 gün | 17-22 gün / 1-6 gün |
| Yüksek kademedeki günlerin gerçekten doğurgan olanı | | %46-73 |
| Takvimle yumurtlama ± tuttu (hedef %80) | | %82-95 |
| Doruk + 3. günde regl aralığı tuttu (hedef %80) | %63-68 | %76-82 |
| Doruk + 3. günde ortalama hata | 2,0-2,4 gün | 1,5-2,0 gün |
| Doruk + 3. günde yumurtlama ± tuttu | %57-60 | %84-85 |
| Dorukla doğurgan günlerden pencere dışında kalan | %18-20 | %4-5 |

Dorukta kalan %4-5, doruğun yumurtlamadan 4 günden fazla saptığı döngülerden geliyor. Simülasyonda bu oran %8 alındı, gerçekte daha düşük olabilir.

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

Simülasyon (40 sanal kadın, 12-29. döngüler, `standart`):

| Senaryo | Ort. hata önce | Ort. hata sonra | Kaydırılan tahmin | Gecikmede güncel tahminin tutma oranı |
|---|---|---|---|---|
| Durağan, sapma 2 gün | 1,75 | 1,75 | %0 | %93 |
| Durağan, sapma 3 gün | 2,58 | 2,58 | %0 | %91 |
| Döngüler +0,5 gün/döngü uzuyor | 1,92 | 1,02 | %94 | %96 |
| 15. döngüden sonra +5 gün basamak | 2,02 | 2,06 | %8 | %80 |
| Döngülerin %15'i +6 gün uzun (sağa çarpık) | 2,12 | 2,13 | %1 | %74 |

## Yedek dosyası (0.12.0)

İndirilen yedek dosyası şifresizdir. Paylaşım, widget ve partner kanallarının anahtarları bu dosyaya girmez. Bulut yedeği yedek koduyla şifrelendiği için anahtarları taşır. Anahtarsız bir dosya geri yüklenince bu cihazdaki paylaşım silinmez.
