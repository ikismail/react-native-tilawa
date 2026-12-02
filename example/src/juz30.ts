export interface Surah {
  number: number;
  name: string;
  arabic: string;
  ayahs: number;
}

/** Juz 'Amma (Juz 30): surahs 78–114. */
export const JUZ_30: Surah[] = [
  { number: 78, name: 'An-Naba', arabic: 'النبأ', ayahs: 40 },
  { number: 79, name: "An-Nazi'at", arabic: 'النازعات', ayahs: 46 },
  { number: 80, name: 'Abasa', arabic: 'عبس', ayahs: 42 },
  { number: 81, name: 'At-Takwir', arabic: 'التكوير', ayahs: 29 },
  { number: 82, name: 'Al-Infitar', arabic: 'الانفطار', ayahs: 19 },
  { number: 83, name: 'Al-Mutaffifin', arabic: 'المطففين', ayahs: 36 },
  { number: 84, name: 'Al-Inshiqaq', arabic: 'الانشقاق', ayahs: 25 },
  { number: 85, name: 'Al-Buruj', arabic: 'البروج', ayahs: 22 },
  { number: 86, name: 'At-Tariq', arabic: 'الطارق', ayahs: 17 },
  { number: 87, name: "Al-A'la", arabic: 'الأعلى', ayahs: 19 },
  { number: 88, name: 'Al-Ghashiyah', arabic: 'الغاشية', ayahs: 26 },
  { number: 89, name: 'Al-Fajr', arabic: 'الفجر', ayahs: 30 },
  { number: 90, name: 'Al-Balad', arabic: 'البلد', ayahs: 20 },
  { number: 91, name: 'Ash-Shams', arabic: 'الشمس', ayahs: 15 },
  { number: 92, name: 'Al-Layl', arabic: 'الليل', ayahs: 21 },
  { number: 93, name: 'Ad-Duha', arabic: 'الضحى', ayahs: 11 },
  { number: 94, name: 'Ash-Sharh', arabic: 'الشرح', ayahs: 8 },
  { number: 95, name: 'At-Tin', arabic: 'التين', ayahs: 8 },
  { number: 96, name: "Al-'Alaq", arabic: 'العلق', ayahs: 19 },
  { number: 97, name: 'Al-Qadr', arabic: 'القدر', ayahs: 5 },
  { number: 98, name: 'Al-Bayyinah', arabic: 'البينة', ayahs: 8 },
  { number: 99, name: 'Az-Zalzalah', arabic: 'الزلزلة', ayahs: 8 },
  { number: 100, name: "Al-'Adiyat", arabic: 'العاديات', ayahs: 11 },
  { number: 101, name: "Al-Qari'ah", arabic: 'القارعة', ayahs: 11 },
  { number: 102, name: 'At-Takathur', arabic: 'التكاثر', ayahs: 8 },
  { number: 103, name: "Al-'Asr", arabic: 'العصر', ayahs: 3 },
  { number: 104, name: 'Al-Humazah', arabic: 'الهمزة', ayahs: 9 },
  { number: 105, name: 'Al-Fil', arabic: 'الفيل', ayahs: 5 },
  { number: 106, name: 'Quraysh', arabic: 'قريش', ayahs: 4 },
  { number: 107, name: "Al-Ma'un", arabic: 'الماعون', ayahs: 7 },
  { number: 108, name: 'Al-Kawthar', arabic: 'الكوثر', ayahs: 3 },
  { number: 109, name: 'Al-Kafirun', arabic: 'الكافرون', ayahs: 6 },
  { number: 110, name: 'An-Nasr', arabic: 'النصر', ayahs: 3 },
  { number: 111, name: 'Al-Masad', arabic: 'المسد', ayahs: 5 },
  { number: 112, name: 'Al-Ikhlas', arabic: 'الإخلاص', ayahs: 4 },
  { number: 113, name: 'Al-Falaq', arabic: 'الفلق', ayahs: 5 },
  { number: 114, name: 'An-Nas', arabic: 'الناس', ayahs: 6 },
];

export const surahByNumber = (n: number) => JUZ_30.find((s) => s.number === n);
