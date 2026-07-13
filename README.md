# KaloriTakip 🔥

Yapay zeka destekli kalori ve beslenme takip uygulaması (PWA). iPhone dahil her cihazda tarayıcıdan çalışır, ana ekrana eklenebilir.

## Özellikler

- 📷 **Fotoğrafla analiz** — yemeğinin fotoğrafını çek, yapay zeka (OpenAI görüntü analizi) besinleri tanıyıp kalori ve makroları tahmin etsin
- ✏️ **Tarifle analiz** — "2 yumurta, 1 dilim ekmek" yaz, AI hesaplasın
- ➕ **Manuel giriş** — besin ve değerleri elle gir
- 🎯 **Günlük hedefler** — kalori + protein/karbonhidrat/yağ; Mifflin-St Jeor formülüyle kişisel hedef hesaplama
- 💧 **Su takibi** — bardak bardak işaretle
- ⚖️ **Kilo takibi** — grafikli
- 🔥 **Seri (streak)** — hedefin altında kaldığın gün serisi
- 📊 **Geçmiş** — son 7 gün kalori grafiği, günlük dökümler
- 💾 **Yedekleme** — JSON dışa/içe aktarma (iCloud Drive üzerinden cihazlar arası taşınabilir)

## Kurulum

Statik bir web uygulamasıdır; herhangi bir HTTP sunucusuyla çalışır:

```
npx serve .
```

### iPhone'da kullanmak

1. Uygulamayı HTTPS destekli bir yerde barındır (örn. GitHub Pages)
2. Safari'de aç → Paylaş → **Ana Ekrana Ekle**
3. Ayarlar sekmesinden OpenAI API anahtarını gir ([platform.openai.com/api-keys](https://platform.openai.com/api-keys))

## Gizlilik

Tüm veriler tarayıcının yerel depolamasında (localStorage) tutulur; hiçbir sunucuya gönderilmez. Tek istisna: fotoğraf/tarif analizi için görüntü doğrudan senin API anahtarınla OpenAI'ye gönderilir.

## Teknik

- Saf HTML/CSS/JS — framework yok, derleme yok
- PWA: manifest + service worker (çevrimdışı çalışır, AI analizi hariç)
- AI: OpenAI Chat Completions API, görüntü girdisi `detail: low` (maliyet ~fotoğraf başına 1-2 kuruş)
