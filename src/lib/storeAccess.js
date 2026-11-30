// 龍華珈琲 at Ennoji: directions, hours and address. Shared by the access page (src/pages/AccessSection.jsx) and the
// store page's shop information (src/components/StoreStory.jsx), so they are written in one place.
export const ACCESS_TEXT = {
  ja: {
    eyebrow: "Access",
    title: "龍華珈琲へのアクセス",
    accessLabel: "アクセス",
    kitaName: "北鎌倉駅",
    kitaTime: "JR横須賀線　徒歩 15分",
    kamaName: "鎌倉駅",
    kamaTime: "JR横須賀線　徒歩 20分",
    busName: "建長寺バス停",
    busTime: "江ノ電バス　徒歩 5分",
    hoursLabel: "営業時間",
    spring: "春〜秋（3〜11月）",
    winter: "冬（12〜2月）",
    irregular: "※ 不定休。営業日はInstagramにてご確認ください。",
    addrLabel: "住所",
    addr: ["〒247-0062", "神奈川県鎌倉市山ノ内1543", "円応寺内"],
    mapLink: "Google Maps で確認 →",
  },
  en: {
    eyebrow: "Access",
    title: "Getting to Ryuge Coffee",
    accessLabel: "Directions",
    kitaName: "Kita-Kamakura Station",
    kitaTime: "JR Yokosuka Line — 15 min walk",
    kamaName: "Kamakura Station",
    kamaTime: "JR Yokosuka Line — 20 min walk",
    busName: "Kenchoji Bus Stop",
    busTime: "Enoden Bus — 5 min walk",
    hoursLabel: "Hours",
    spring: "Spring–Autumn (Mar–Nov)",
    winter: "Winter (Dec–Feb)",
    irregular: "* Hours may vary. Check Instagram for the latest schedule.",
    addrLabel: "Address",
    addr: ["1543 Yamanouchi, Kamakura", "Kanagawa 247-0062", "Inside Ennoji Temple"],
    mapLink: "View on Google Maps →",
  },
  es: {
    eyebrow: "Acceso",
    title: "Cómo llegar a Ryuge Coffee",
    accessLabel: "Cómo llegar",
    kitaName: "Estación Kita-Kamakura",
    kitaTime: "Línea JR Yokosuka — 15 min a pie",
    kamaName: "Estación Kamakura",
    kamaTime: "Línea JR Yokosuka — 20 min a pie",
    busName: "Parada Kenchoji",
    busTime: "Bus Enoden — 5 min a pie",
    hoursLabel: "Horario",
    spring: "Primavera–Otoño (mar–nov)",
    winter: "Invierno (dic–feb)",
    irregular: "* Horario irregular. Consulta Instagram para más detalles.",
    addrLabel: "Dirección",
    addr: ["1543 Yamanouchi, Kamakura", "Kanagawa 247-0062", "Dentro del Templo Ennoji"],
    mapLink: "Ver en Google Maps →",
  },
};

export const routes = (t) => [
  { name: t.kitaName, time: t.kitaTime },
  { name: t.kamaName, time: t.kamaTime },
  { name: t.busName,  time: t.busTime  },
];

export const hours = (t) => [
  { season: t.spring, time: "9:00–16:00" },
  { season: t.winter, time: "9:00–15:30" },
];

export const MAP_URL = "https://www.google.com/maps/search/?api=1&query=神奈川県鎌倉市山ノ内1543円応寺";
