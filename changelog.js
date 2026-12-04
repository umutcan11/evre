// Sürüm notları. Hem uygulama ("Yenilikler" notu) hem bildirim sunucusu (güncelleme bildirimi) buradan okur.
// Yeni sürüm: VERSION'ı artır, listenin başına bir kayıt ekle.
// notify: true olan sürümler bildirimi açık telefonlara bir kez "Evre güncellendi" bildirimi olarak gider.

export const VERSION = '0.13.0';

export const CHANGES = [
  {
    v: '0.13.0',
    notify: true,
    title: 'Kayıt bildirimleri ve bildirim paneli',
    items: [
      'Paylaşım açıkken her gün kaydı ve regl kaydı partnere bildirim olarak gider. Ne girildiği yazar. Art arda girilenler 2 dakika içinde tek bildirimde toplanır, geri alınanlar gitmez.',
      'Kayıt bildirimleri Biz sekmesinden kapatılabilir.',
      'Sağ üstteki zil: bu telefona gelen bütün bildirimlerin listesi. Okunmamışlar işaretli.',
    ],
  },
  {
    v: '0.12.1',
    notify: true,
    title: 'Gecikmiş yumurtlamada doğru tahmin',
    items: [
      'Akıntı doruğu geç bir günde görülürse regl tahmini artık doruğu izliyor. 0.12.0 bu durumda regli doruktan birkaç gün sonraya koyabiliyordu.',
      'En olası günün kendisinde artık “Regl gecikti” yazmıyor.',
      'Yapışkan akıntı da olası doğurgan günleri başlatıyor.',
      'Yanlışlıkla onaylanmış çok kısa bir döngü tahmini bozmuyor.',
    ],
  },
  {
    v: '0.12.0',
    notify: true,
    title: 'Daha doğru doğurgan günler',
    items: [
      'Doğurgan günler iki kademeli: yüksek ihtimal ve olası. Tahminin belirsizliği hesaba katılıyor. Eski 7 günlük pencere doğurgan günlerin üçte birine kadarını dışarıda bırakıyordu.',
      'Ana ekranda bugünün doğurganlık ihtimali yazıyor.',
      'Akıntı doruğu görülünce doğurgan dönem doruktan sonraki 3. günün sonunda kapanıyor. Regl tahmini doruğu ve takvimi birlikte kullanıyor.',
      '“Tahmin isabeti” artık o gün ekranda gördüğün aralıkla ölçülüyor. Regl gecikince takvimde güncel tahmin işaretleniyor.',
      'İndirilen yedek dosyasında paylaşım anahtarları yer almıyor.',
    ],
  },
  {
    v: '0.11.0',
    notify: true,
    title: 'Gecikince güncellenen tahmin',
    items: [
      'Regl en olası günde başlamazsa tahmin her gün yeniden hesaplanıyor: “Bugün başlama ihtimali %40, 3 gün içinde %85” gibi.',
      'Regller hep tahminden geç ya da hep erken geliyorsa bu fark ediliyor ve tahmin o yöne kaydırılıyor.',
      'Ayarlar > Tahmin aralığı: Standart (%80) ya da Dar (%60).',
    ],
  },
  {
    v: '0.10.1',
    notify: true,
    title: 'Daha dar tahmin aralığı',
    items: [
      'Uzun süredir kayıt girenlerde tarih aralığı gereğinden genişti. Tek bir sapmalı döngü aralığı aylarca şişiriyordu.',
      'Artık aralık son 24 tahminin gerçek hatalarına göre kuruluyor ve kayıt arttıkça daralıyor.',
    ],
  },
  {
    v: '0.10.0',
    notify: true,
    title: 'Partnere tam görünüm, hazır durumlar ve döngü grafiği',
    items: [
      'Paylaşım açıkken partner tüm takvimi, geçmiş döngüleri, akıntı ve belirti kayıtlarını kendi Takvim sekmesinde görüyor.',
      'Partnere yeni bildirimler: doğurgan pencere başlayınca, yumurtlama doğrulanınca, şiddetli bir belirti girince. Paylaşım kapatılırsa da haber gidiyor.',
      'Biz ekranında tek dokunuşla durum: “Bugün halsizim”, “Kramp var, sıcak su torbası iyi gelir” gibi. Metniyle bildirim olarak gidiyor.',
      'Olası doruk: hiç “Yumurta akı gibi” seçilmeyen döngülerde en kaygan kremsi günden yumurtlama tahmini.',
      'Takvim’de son 12 döngünün grafiği, normal aralık (24-38 gün) bandıyla.',
    ],
  },
  {
    v: '0.9.0',
    notify: true,
    title: 'Daha güvenilir bildirimler',
    items: [
      'iPhone bildirimi artık uygulamanın arka planda çalışmasını beklemeden kendisi gösteriyor. Hatırlatma ve güncelleme bildirimleri kaçmıyor.',
      'Ayarlar > Bildirimler > Son bildirimler: sunucunun ne zaman ne gönderdiği ve Apple’ın teslim alıp almadığı görünüyor.',
      'Bildirim kaydı günde bir kendiliğinden yenileniyor. iPhone aboneliği değiştirse bile bildirimler kesilmiyor.',
    ],
  },
  {
    v: '0.8.0',
    notify: true,
    title: 'Daha isabetli tahmin',
    items: [
      'Az döngü varken tahmin 29 güne doğru çekiliyor. Bir iki döngü tek başına yanıltmıyor, veri arttıkça kendi döngün ağır basıyor.',
      'Tarih aralığı %80 olasılıkla tutacak şekilde kuruluyor. Yeterli geçmiş olunca aralık senin gerçek tahmin hatalarına göre ayarlanıyor.',
      'Ana ekranda tahmin isabeti, Takvim’de her döngüde tahminin kaç gün şaştığı görünüyor.',
      'Biz ekranı sadeleşti: paylaşım açıksa her şey görünür, tek kontrol paylaşımı açıp kapatmak.',
      'Aynı anda gelen iki güncellemede partnerin eski özeti görmesine ya da hatırlatmanın gereksiz gelmesine yol açan bir sunucu hatası düzeltildi.',
    ],
  },
  {
    v: '0.7.0',
    notify: true,
    title: 'Belirtiler ve regl yaklaşınca bildirim',
    items: [
      'Kramp, baş ağrısı, keyifsizlik gibi 10 belirti hafif, orta ya da şiddetli olarak işaretlenebiliyor.',
      'İki döngü sonra reglden önce neyin arttığı Takvim’deki belirti haritasında görünüyor.',
      'Reglden 2 gün önce ve beklenen aralık geçince sabah bildirim geliyor. Paylaşım açıksa partnere de gidiyor.',
      'Partner paylaşımı tek dokunuşla açılıyor ve açınca her şey paylaşılıyor. İstemediğini tek tek kapatabilirsin.',
    ],
  },
  {
    v: '0.6.0',
    notify: true,
    title: 'Ana ekran ve kilit ekranı widget’ı',
    items: [
      'Ayarlar > Widget’tan betiği kopyalayıp ücretsiz Scriptable uygulamasına yapıştır.',
      'Ana ekranda döngü günü, evre ve sonraki regl görünür. Kilit ekranı için küçük boyutları da var.',
      'Widget verisi de uçtan uca şifreli.',
    ],
  },
  {
    v: '0.5.0',
    notify: true,
    title: 'Biz: partner paylaşımı ve notlar',
    items: [
      'Biz sekmesinden paylaşımı açıp partnerine davet bağlantısı gönderebilirsin.',
      'Neyin görüneceğini sen seçersin: tahmin, evre, doğurgan pencere, günlük kayıt.',
      'Birbirinize destek notu yazabilirsiniz. Not gelince bildirim düşer.',
      'Her şey uçtan uca şifreli. Paylaşımı kapatınca sunucudaki her şey silinir.',
    ],
  },
  {
    v: '0.4.0',
    notify: true,
    title: 'Şifreli bulut yedeği',
    items: [
      'Ayarlar > Bulut yedeği’nden açabilirsin. Kayıtların telefonda şifrelenip otomatik yedeklenir.',
      'Sana verilen 16 haneli kodla başka bir telefonda ya da uygulamayı silip yeniden kurunca kayıtların geri gelir.',
      'Sunucu yedeğin içeriğini okuyamaz. Kodu sadece sen bilirsin.',
    ],
  },
  {
    v: '0.3.0',
    notify: true,
    title: 'Tema seçimi ve kayıtları düzeltme',
    items: [
      'Ayarlar’dan açık, koyu ya da telefonun temasını seçebilirsin.',
      'Takvim’de geçmiş regl ve günlük kayıtlarını görüp düzeltebilirsin.',
      'Her kayıttan sonra birkaç saniye “Geri al” düğmesi çıkar.',
      'Güncellemeler artık bu notla ve bildirimle duyurulacak.',
    ],
  },
  {
    v: '0.2.0',
    notify: false,
    title: 'Yeni tasarım ve akıntı kaydı',
    items: [
      'Ay evresi temalı yeni ana ekran.',
      'Akıntı kaydıyla yumurtlama günü doğrulanabiliyor.',
      'Kayıt girilmeyen günlerde hatırlatma bildirimi.',
    ],
  },
];

// '0.10.0' > '0.9.0' gibi karşılaştırma
export function newer(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b || '0').split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0);
  }
  return false;
}
