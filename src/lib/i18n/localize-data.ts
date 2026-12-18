import { getTranslations, localizedCategory, enumLabel, type RivetLocale } from '../i18n-core';
import type { OrchestratedBrief } from '../ai/orchestrator';

/**
 * Pure runtime localization for database-stored & rule-generated English text
 * (store names, Indian cities, incident titles, priority reasons, recommended actions,
 * AI brief prose, departments, signal summaries).
 * Preserves numbers (0-9), store codes (BLR-02, ST-...), P1..P4 badges, and σ scores.
 */

const CITY_TRANS: Record<string, { hi: string; kn: string; te: string }> = {
  'new delhi': { hi: 'नई दिल्ली', kn: 'ಹೊಸ ದೆಹಲಿ', te: 'న్యూఢిల్లీ' },
  delhi: { hi: 'दिल्ली', kn: 'ದೆಹಲಿ', te: 'ఢిల్లీ' },
  bengaluru: { hi: 'बेंगलुरु', kn: 'ಬೆಂಗಳೂರು', te: 'బెంగళూరు' },
  bangalore: { hi: 'बेंगलुरु', kn: 'ಬೆಂಗಳೂರು', te: 'బెంగళూరు' },
  mumbai: { hi: 'मुंबई', kn: 'ಮುಂಬೈ', te: 'ముంబై' },
  'navi mumbai': { hi: 'नवी मुंबई', kn: 'ನವಿ ಮುಂಬೈ', te: 'నవీ ముంబై' },
  thane: { hi: 'ठाणे', kn: 'ಥಾಣೆ', te: 'థానే' },
  chennai: { hi: 'चेन्नई', kn: 'ಚೆನ್ನೈ', te: 'చెన్నై' },
  hyderabad: { hi: 'हैदराबाद', kn: 'ಹೈದರಾಬಾದ್', te: 'హైదరాబాద్' },
  gurugram: { hi: 'गुरुग्राम', kn: 'ಗುರುಗ್ರಾಮ್', te: 'గురుగ్రామ్' },
  gurgaon: { hi: 'गुरुग्राम', kn: 'ಗುರುಗ್ರಾಮ್', te: 'గురుగ్రామ్' },
  noida: { hi: 'नोएडा', kn: 'ನೋಯ್ಡಾ', te: 'నోయిడా' },
  jaipur: { hi: 'जयपुर', kn: 'ಜೈಪುರ', te: 'జైపూర్' },
  kolkata: { hi: 'कोलकाता', kn: 'ಕೋಲ್ಕತ್ತಾ', te: 'కోల్‌కతా' },
  howrah: { hi: 'हावड़ा', kn: 'ಹೌರಾ', te: 'హౌరా' },
  siliguri: { hi: 'सिलीगुड़ी', kn: 'ಸಿಲಿಗುರಿ', te: 'సిలిగురి' },
  pune: { hi: 'पुणे', kn: 'ಪುಣೆ', te: 'పుణె' },
  nashik: { hi: 'नाशिक', kn: 'ನಾಸಿಕ್', te: 'నాసిక్' },
  ahmedabad: { hi: 'अहमदाबाद', kn: 'ಅಹಮದಾಬಾದ್', te: 'అహ్మదాబాద్' },
  surat: { hi: 'सूरत', kn: 'ಸೂರತ್', te: 'సూరత్' },
  vadodara: { hi: 'वडोदरा', kn: 'ವಡೋದರಾ', te: 'వడోదర' },
  nagpur: { hi: 'नागपुर', kn: 'ನಾಗ್ಪುರ', te: 'నాగ్‌పూర్' },
  kochi: { hi: 'कोच्चि', kn: 'ಕೊಚ್ಚಿ', te: 'కొచ్చి' },
  coimbatore: { hi: 'कोयंबटूर', kn: 'ಕೊಯಮತ್ತೂರು', te: 'కోయంబత్తూరు' },
  madurai: { hi: 'मदुरै', kn: 'ಮದುರೈ', te: 'మధురై' },
  salem: { hi: 'सेलम', kn: 'ಸೇಲಂ', te: 'సేలం' },
  tiruchirappalli: { hi: 'तिरुचिरापल्ली', kn: 'ತಿರುಚಿರಾಪಳ್ಳಿ', te: 'తిరుచిరాపల్లి' },
  lucknow: { hi: 'लखनऊ', kn: 'ಲಕ್ನೋ', te: 'లక్నో' },
  kanpur: { hi: 'कानपुर', kn: 'ಕಾನ್ಪುರ', te: 'కాన్పూర్' },
  chandigarh: { hi: 'चंडीगढ़', kn: 'ಚಂಡೀಗಢ', te: 'చండీగఢ్' },
  ludhiana: { hi: 'लुधियाना', kn: 'ಲುಧಿಯಾನ', te: 'లుధియానా' },
  dehradun: { hi: 'देहरादून', kn: 'ಡೆಹ್ರಾಡೂನ್', te: 'డెహ్రాడూన్' },
  patna: { hi: 'पटना', kn: 'ಪಾಟ್ನಾ', te: 'పాట్నా' },
  ranchi: { hi: 'रांची', kn: 'ರಾಂಚಿ', te: 'రాంచీ' },
  bhubaneswar: { hi: 'भुवनेश्वर', kn: 'ಭುವನೇಶ್ವರ', te: 'భువనేశ్వర్' },
  guwahati: { hi: 'गुवाहाटी', kn: 'ಗುವಾಹಟಿ', te: 'గువాహటి' },
  bhopal: { hi: 'भोपाल', kn: 'ಭೋಪಾಲ್', te: 'భోపాల్' },
  indore: { hi: 'इंदौर', kn: 'ಇಂದೋರ್', te: 'ఇండోర్' },
  jabalpur: { hi: 'जबलपुर', kn: 'ಜಬಲ್ಪುರ', te: 'జబల్‌పూర్' },
  ujjain: { hi: 'उज्जैन', kn: 'ಉಜ್ಜಯಿನಿ', te: 'ఉజ్జయిని' },
  gwalior: { hi: 'ग्वालियर', kn: 'ಗ್ವಾಲಿಯರ್', te: 'గ్వాలియర్' },
  raipur: { hi: 'रायपुर', kn: 'ರಾಯ್ಪುರ', te: 'రాయ్‌పూర్' },
  bhilai: { hi: 'भिलाई', kn: 'ಭಿಲಾಯಿ', te: 'భిలాయ్' },
  srinagar: { hi: 'श्रीनगर', kn: 'ಶ್ರೀನಗರ', te: 'శ్రీనగర్' },
  jammu: { hi: 'जम्मू', kn: 'ಜಮ್ಮು', te: 'జమ్మూ' },
  leh: { hi: 'लेह', kn: 'ಲೇಹ್', te: 'లేహ్' },
  kashmir: { hi: 'कश्मीर', kn: 'ಕಾಶ್ಮೀರ', te: 'కాశ్మీర్' },
  ladakh: { hi: 'लद्दाख', kn: 'ಲಡಾಖ್', te: 'లడఖ్' },
  'north region': { hi: 'उत्तर क्षेत्र', kn: 'ಉತ್ತರ ಪ್ರದೇಶ', te: 'ఉత్తర ప్రాంతం' },
  'south region': { hi: 'दक्षिण क्षेत्र', kn: 'ದಕ್ಷಿಣ ಪ್ರದೇಶ', te: 'దక్షిణ ప్రాంతం' },
  'west region': { hi: 'पश्चिम क्षेत्र', kn: 'ಪಶ್ಚಿಮ ಪ್ರದೇಶ', te: 'పశ్చిమ ప్రాంతం' },
  'east region': { hi: 'पूर्व क्षेत्र', kn: 'ಪೂರ್ವ ಪ್ರದೇಶ', te: 'తూర్పు ప్రాంతం' },
  'central region': { hi: 'मध्य क्षेत्र', kn: 'ಮಧ್ಯ ಪ್ರದೇಶ', te: 'మధ్య ప్రాంతం' },
};

const STORE_TOKEN_TRANS: [RegExp, { hi: string; kn: string; te: string }][] = [
  [/\bDemo Mart\b/gi, { hi: 'डेमो मार्ट', kn: 'ಡೆಮೋ ಮಾರ್ಟ್', te: 'డెమో మార్ట్' }],
  [/\bSaffron Hyper\b/gi, { hi: 'सैफ्रॉन हाइपर', kn: 'ಸ್ಯಾಫ್ರನ್ ಹೈಪರ್', te: 'శాఫ్రాన్ హైపర్' }],
  [/\bSaffron Market\b/gi, { hi: 'सैफ्रॉन मार्केट', kn: 'ಸ್ಯಾಫ್ರನ್ ಮಾರ್ಕೆಟ್', te: 'శాఫ్రాన్ మార్కెట్' }],
  [/\bSaffron Express\b/gi, { hi: 'सैफ्रॉन एक्सप्रेस', kn: 'ಸ್ಯಾಫ್ರನ್ ಎಕ್ಸ್‌ಪ್ರೆಸ್', te: 'శాఫ్రాన్ ఎక్స్‌ప్రెస్' }],
  [/\bSaffron Mart\b/gi, { hi: 'सैफ्रॉन मार्ट', kn: 'ಸ್ಯಾಫ್ರನ್ ಮಾರ್ಟ್', te: 'శాఫ్రాన్ మార్ట్' }],
  [/\bSaffron Fresh\b/gi, { hi: 'सैफ्रॉन फ्रेश', kn: 'ಸ್ಯಾಫ್ರನ್ ಫ್ರೆಶ್', te: 'శాఫ్రాన్ ఫ్రెష్' }],
  [/\bSaffron Plaza\b/gi, { hi: 'सैफ्रॉन प्लाजा', kn: 'ಸ್ಯಾಫ್ರನ್ ಪ್ಲಾಜಾ', te: 'శాఫ్రాన్ ప్లాజా' }],
  [/\bSaffron\b/gi, { hi: 'सैफ्रॉन', kn: 'ಸ್ಯಾಫ್ರನ್', te: 'శాఫ్రాన్' }],
  [/\bNavi Mumbai\b/gi, { hi: 'नवी मुंबई', kn: 'ನವಿ ಮುಂಬೈ', te: 'నవీ ముంబై' }],
  [/\bNew Delhi\b/gi, { hi: 'नई दिल्ली', kn: 'ಹೊಸ ದೆಹಲಿ', te: 'న్యూఢిల్లీ' }],
  [/\bT\.?\s*Nagar\b/gi, { hi: 'टी नगर', kn: 'ಟಿ ನಗರ', te: 'టి నగర్' }],
  [/\bAnna Nagar\b/gi, { hi: 'अन्ना नगर', kn: 'ಅಣ್ಣಾ ನಗರ', te: 'అన్నా ನగర్' }],
  [/\bLajpat Nagar\b/gi, { hi: 'लाजपत नगर', kn: 'ಲಜಪತ್ ನಗರ', te: 'లజ్‌పత్ నగర్' }],
  [/\bMayur Vihar\b/gi, { hi: 'मयूर विहार', kn: 'ಮಯೂರ್ ವಿಹಾರ್', te: 'మయూర్ విహార్' }],
  [/\bIndiranagar\b/gi, { hi: 'इंदिरानगर', kn: 'ಇಂದಿರಾನಗರ', te: 'ఇందిరానగర్' }],
  [/\bWhitefield\b/gi, { hi: 'व्हाइटफील्ड', kn: 'ವೈಟ್‌ಫೀಲ್ಡ್', te: 'వైట్‌ఫీల్డ్' }],
  [/\bJayanagar\b/gi, { hi: 'जयनगर', kn: 'ಜಯನಗರ', te: 'జయనగర్' }],
  [/\bKoramangala\b/gi, { hi: 'कोरमंगला', kn: 'ಕೋರಮಂಗಲ', te: 'కోరమంగళ' }],
  [/\bVelachery\b/gi, { hi: 'वेलाचेरी', kn: 'ವೇಲಾಚೇರಿ', te: 'వేలచేరి' }],
  [/\bAdyar\b/gi, { hi: 'अड्यार', kn: 'ಅಡ್ಯಾರ್', te: 'అడయార్' }],
  [/\bMylapore\b/gi, { hi: 'मायलापुर', kn: 'ಮೈಲಾಪುರ', te: 'మైలాపూర్' }],
  [/\bKukatpally\b/gi, { hi: 'कुकटपल्ली', kn: 'ಕುಕಟ್‌ಪಲ್ಲಿ', te: 'కూకట్‌పల్లి' }],
  [/\bGhodbunder\b/gi, { hi: 'घोड़बंदर', kn: 'ಘೋಡ್‌ಬಂದರ್', te: 'ఘోడ్‌బందర్' }],
  [/\bPowai\b/gi, { hi: 'पवई', kn: 'ಪೊವೈ', te: 'పొవాయ్' }],
  [/\bDadar\b/gi, { hi: 'दादर', kn: 'ದಾದರ್', te: 'దాదర్' }],
  [/\bAndheri\b/gi, { hi: 'अंधेरी', kn: 'ಅಂಧೇರಿ', te: 'అంధేరి' }],
  [/\bBorivali\b/gi, { hi: 'बोरीवली', kn: 'ಬೊರಿವಲಿ', te: 'బోరివలి' }],
  [/\bGariahat\b/gi, { hi: 'गरियाहाट', kn: 'ಗರಿಯಾಹಾಟ್', te: 'గరియాహాట్' }],
  [/\bLal Chowk\b/gi, { hi: 'लाल चौक', kn: 'ಲಾಲ್ ಚೌಕ್', te: 'లాల్ చౌక్' }],
  [/\bNorth\b/gi, { hi: 'उत्तर', kn: 'ಉತ್ತರ', te: 'ఉత్తర' }],
  [/\bSouth\b/gi, { hi: 'दक्षिण', kn: 'ದಕ್ಷಿಣ', te: 'దక్షిణ' }],
  [/\bEast\b/gi, { hi: 'पूर्व', kn: 'ಪೂರ್ವ', te: 'తూర్పు' }],
  [/\bWest\b/gi, { hi: 'पश्चिम', kn: 'ಪಶ್ಚಿಮ', te: 'పశ్చిమ' }],
  [/\bCentral\b/gi, { hi: 'मध्य', kn: 'ಮಧ್ಯ', te: 'సెంట్రల్' }],
  [/\bMetro\b/gi, { hi: 'मेट्रो', kn: 'ಮೆಟ್ರೋ', te: 'మెట్రో' }],
  [/\bExpress\b/gi, { hi: 'एक्सप्रेस', kn: 'ಎಕ್ಸ್‌ಪ್ರೆಸ್', te: 'ఎక్స్‌ప్రెస్' }],
  [/\bHyper\b/gi, { hi: 'हाइपर', kn: 'ಹೈಪರ್', te: 'హైపర్' }],
  [/\bMarket\b/gi, { hi: 'मार्केट', kn: 'ಮಾರ್ಕೆಟ್', te: 'మార్కెట్' }],
  [/\bPlaza\b/gi, { hi: 'प्लाजा', kn: 'ಪ್ಲಾಜಾ', te: 'ప్లాజా' }],
  [/\bHub\b/gi, { hi: 'हब', kn: 'ಹಬ್', te: 'హబ్' }],
  [/\bMall\b/gi, { hi: 'मॉल', kn: 'ಮಾಲ್', te: 'మాల్' }],
  [/\bMart\b/gi, { hi: 'मार्ट', kn: 'ಮಾರ್ಟ್', te: 'మార్ట్' }],
  [/\bRoad\b/gi, { hi: 'रोड', kn: 'ರೋಡ್', te: 'రోడ్' }],
  [/\bSector\b/gi, { hi: 'सेक्टर', kn: 'ಸೆಕ್ಟರ್', te: 'సెక్టార్' }],
  [/\bNagar\b/gi, { hi: 'नगर', kn: 'ನಗರ', te: 'నగర్' }],
  [/\bCity\b/gi, { hi: 'सिटी', kn: 'ಸಿಟಿ', te: 'సిటీ' }],
  [/\bStore\b/gi, { hi: 'स्टोर', kn: 'ಮಳಿಗೆ', te: 'స్టోర్' }],
];

export function localizeCityName(city: string, locale: RivetLocale): string {
  if (locale === 'en' || !city) return city;
  const hit = CITY_TRANS[city.trim().toLowerCase()];
  if (hit) return hit[locale];
  return localizeStoreName(city, locale);
}

export function localizeStoreName(name: string, locale: RivetLocale): string {
  if (locale === 'en' || !name) return name;
  let out = name;
  for (const [key, trans] of Object.entries(CITY_TRANS)) {
    const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    out = out.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), trans[locale]);
  }
  for (const [rx, trans] of STORE_TOKEN_TRANS) {
    out = out.replace(rx, trans[locale]);
  }
  return out;
}

const CAT_PHRASE_MAP: [RegExp, string][] = [
  [/billing\s*\/\s*payment\s*failures?/i, 'billing_payment'],
  [/billing\s+payment/i, 'billing_payment'],
  [/checkout\s*queue/i, 'checkout_queue'],
  [/refrigeration(?:\s*&\s*cold[\s-]chain)?/i, 'refrigeration'],
  [/shelf\s*availability/i, 'shelf_availability'],
  [/stock\s*shortage/i, 'stock_shortage'],
  [/staff\s*behaviou?r/i, 'staff_behavior'],
  [/returns?\s*\/\s*refunds?/i, 'returns_refunds'],
  [/app\s*\/\s*website/i, 'app_website'],
  [/price\s*integrity/i, 'price_integrity'],
  [/cleanliness/i, 'cleanliness'],
  [/promotions?/i, 'promotion'],
  [/delivery/i, 'delivery'],
  [/hvac/i, 'hvac'],
  [/safety/i, 'safety'],
  [/security/i, 'security'],
  [/parking/i, 'parking'],
  [/general/i, 'general'],
];

export function localizeIncidentTitle(title: string, locale: RivetLocale, fallbackCategory?: string | null): string {
  if (locale === 'en' || !title) return title;
  const parts = title.split(/\s*[—–-]\s+/);
  if (parts.length >= 2) {
    const left = parts[0].trim();
    const right = parts.slice(1).join(' — ').trim();
    let catKey = fallbackCategory ?? undefined;
    for (const [rx, k] of CAT_PHRASE_MAP) {
      if (rx.test(left)) {
        catKey = k;
        break;
      }
    }
    const leftLoc = catKey ? localizedCategory(catKey, locale) : localizeStoreName(left, locale);
    const rightLoc = localizeStoreName(right, locale);
    return `${leftLoc} — ${rightLoc}`;
  }
  let out = title;
  for (const [rx, k] of CAT_PHRASE_MAP) {
    if (rx.test(out)) {
      out = out.replace(rx, localizedCategory(k, locale));
    }
  }
  return localizeStoreName(out, locale);
}

const NEXT_STEP_MAP: Record<string, { hi: string; kn: string; te: string }> = {
  'No action required': { hi: 'कोई कार्रवाई आवश्यक नहीं', kn: 'ಯಾವುದೇ ಕ್ರಮ ಅಗತ್ಯವಿಲ್ಲ', te: 'ఎలాంటి చర్య అవసరం లేదు' },
  'Manager: verify submitted evidence': {
    hi: 'प्रबंधक: प्रस्तुत साक्ष्य सत्यापित करें',
    kn: 'ವ್ಯವಸ್ಥಾಪಕರು: ಸಲ್ಲಿಸಿದ ಸಾಕ್ಷ್ಯವನ್ನು ಪರಿಶೀಲಿಸಿ',
    te: 'మేనేజర్: సమర్పించిన ఆధారాన్ని ధృవీకరించండి',
  },
  'Assignee: upload updated evidence': {
    hi: 'नियुक्त व्यक्ति: अद्यतन साक्ष्य अपलोड करें',
    kn: 'ಜವಾಬ್ದಾರರು: ನವೀಕರಿಸಿದ ಸಾಕ್ಷ್ಯವನ್ನು ಅಪ್‌ಲೋಡ್ ಮಾಡಿ',
    te: 'బాధ్యులు: నవీకరించిన ఆధారాన్ని అప్‌లోడ్ చేయండి',
  },
  'Assign an owner immediately': {
    hi: 'तुरंत एक जिम्मेदार अधिकारी नियुक्त करें',
    kn: 'ತಕ್ಷಣವೇ ಜವಾಬ್ದಾರರನ್ನು ನೇಮಿಸಿ',
    te: 'వెంటనే ఒక బాధ్యుడిని నియమించండి',
  },
  'Assign an owner': {
    hi: 'एक जिम्मेदार अधिकारी नियुक्त करें',
    kn: 'ಜವಾಬ್ದಾರರನ್ನು ನೇಮಿಸಿ',
    te: 'బాధ్యుడిని నియమించండి',
  },
  'Follow up: linked task is overdue': {
    hi: 'फ़ॉलो अप: संबंधित कार्य समय-सीमा से अधिक हो गया है',
    kn: 'ಮುಂದಿನ ಕ್ರಮ: ಸಂಪರ್ಕಿತ ಕಾರ್ಯ ವಿಳಂಬವಾಗಿದೆ',
    te: 'ఫాలో అప్: అనుబంధిత పని గడువు మించింది',
  },
  'Owner: acknowledge and start work': {
    hi: 'जिम्मेदार: स्वीकार करें और कार्य शुरू करें',
    kn: 'ಜವಾಬ್ದಾರರು: ಸ್ವೀಕರಿಸಿ ಮತ್ತು ಕೆಲಸ ಪ್ರಾರಂಭಿಸಿ',
    te: 'బాధ్యుడు: అంగీకరించి పనిని ప్రారంభించండి',
  },
  'Complete fix and upload evidence': {
    hi: 'सुधार पूरा करें और साक्ष्य अपलोड करें',
    kn: 'ಪರಿಹಾರವನ್ನು ಪೂರ್ಣಗೊಳಿಸಿ ಮತ್ತು ಸಾಕ್ಷ್ಯ ಅಪ್‌ಲೋಡ್ ಮಾಡಿ',
    te: 'పరిష్కారాన్ని పూర్తి చేసి ఆధారాన్ని అప్‌లోడ్ చేయండి',
  },
  'Critical customer safety complaint — assign an owner immediately.': {
    hi: 'गंभीर ग्राहक सुरक्षा शिकायत — तुरंत एक जिम्मेदार नियुक्त करें।',
    kn: 'ಗಂಭೀರ ಗ್ರಾಹಕ ಸುರಕ್ಷತಾ ದೂರು — ತಕ್ಷಣವೇ ಜವಾಬ್ದಾರರನ್ನು ನೇಮಿಸಿ.',
    te: 'తీవ్రమైన కస్టమర్ భద్రతా ఫిర్యాదు — వెంటనే బాధ్యుడిని నియమించండి.',
  },
};

export function localizeRecommendedAction(text: string | null | undefined, locale: RivetLocale): string {
  if (!text || locale === 'en') return text ?? '';
  const hit = NEXT_STEP_MAP[text.trim()];
  if (hit) return hit[locale];
  let out = localizeStoreName(text, locale);
  if (locale === 'hi') {
    out = out
      .replace(/\bAssign an owner\b/gi, 'जिम्मेदार नियुक्त करें')
      .replace(/\bAssign\b/gi, 'नियुक्त करें')
      .replace(/\bAcknowledge\b/gi, 'स्वीकार करें')
      .replace(/\bVerify\b/gi, 'सत्यापित करें')
      .replace(/\bInspect\b/gi, 'जांच करें')
      .replace(/\bReset\b/gi, 'रीसेट करें');
  } else if (locale === 'kn') {
    out = out
      .replace(/\bAssign an owner\b/gi, 'ಜವಾಬ್ದಾರರನ್ನು ನೇಮಿಸಿ')
      .replace(/\bAssign\b/gi, 'ನೇಮಿಸಿ')
      .replace(/\bAcknowledge\b/gi, 'ಸ್ವೀಕರಿಸಿ')
      .replace(/\bVerify\b/gi, 'ಪರಿಶೀಲಿಸಿ')
      .replace(/\bInspect\b/gi, 'ಪರಿಶೀಲಿಸಿ')
      .replace(/\bReset\b/gi, 'ಮರುಹೊಂದಿಸಿ');
  } else if (locale === 'te') {
    out = out
      .replace(/\bAssign an owner\b/gi, 'బాధ్యుడిని నియమించండి')
      .replace(/\bAssign\b/gi, 'నియమించండి')
      .replace(/\bAcknowledge\b/gi, 'అంగీకరించండి')
      .replace(/\bVerify\b/gi, 'ధృవీకరించండి')
      .replace(/\bInspect\b/gi, 'తనిఖీ చేయండి')
      .replace(/\bReset\b/gi, 'రీసెట్ చేయండి');
  }
  return out;
}

/** Localizes deterministic `decidePriority()` explanations from DB into `hi` / `kn` / `te` keeping numbers exact. */
export function localizePriorityReason(reason: string | null | undefined, locale: RivetLocale): string {
  if (!reason) return '';
  if (locale === 'en') return reason;
  const tr = getTranslations(locale);

  // Extract leading "P1 — Urgent: ..."
  const headMatch = reason.match(/^(P[1-4])\s*—\s*(?:Urgent|High|Normal|Low):\s*(.+)$/i);
  const priorityCode = headMatch ? (headMatch[1].toUpperCase() as 'P1' | 'P2' | 'P3' | 'P4') : null;
  const priText = priorityCode ? `${priorityCode} — ${tr.enums.priority[priorityCode]}: ` : '';
  let body = headMatch ? headMatch[2].trim() : reason.trim();

  // Safety hazard
  const safetyM = body.match(/^a reported safety hazard at this store \((\d+) reports?, (\d+) channels?\)\.?$/i);
  if (safetyM) {
    const [, obs, ch] = safetyM;
    if (locale === 'hi') return `${priText}इस स्टोर पर सुरक्षा जोखिम की सूचना (${obs} रिपोर्ट, ${ch} चैनल)।`;
    if (locale === 'kn') return `${priText}ಈ ಮಳಿಗೆಯಲ್ಲಿ ಸುರಕ್ಷತಾ ಅಪಾಯದ ವರದಿ (${obs} ವರದಿಗಳು, ${ch} ಚಾನೆಲ್‌ಗಳು).`;
    return `${priText}ఈ స్టోర్‌లో భద్రతా ప్రమాదం నివేదించబడింది (${obs} నివేదికలు, ${ch} ఛానెల్‌లు).`;
  }

  // Refrigeration perishable
  const refrigM = body.match(
    /^refrigeration failure threatening perishable products, corroborated by (\d+) report\(s\) on (\d+) channel\(s\)(.*)$/i,
  );
  if (refrigM) {
    const [, obs, ch, tail] = refrigM;
    const capNote =
      /low classification confidence/i.test(tail)
        ? locale === 'hi'
          ? ' (कम वर्गीकरण विश्वास के कारण सीमित, मानवीय समीक्षा आवश्यक)'
          : locale === 'kn'
            ? ' (ಕಡಿಮೆ ವರ್ಗೀಕರಣ ವಿಶ್ವಾಸದಿಂದ ಮಿತಿಯಾಗಿದೆ, ಮಾನವ ಪರಿಶೀಲನೆ ಅಗತ್ಯ)'
            : ' (తక్కువ వర్గీకరణ విశ్వాసం వల్ల పరిమితం చేయబడింది, మానవ సమీక్ష అవసరం)'
        : '';
    if (locale === 'hi')
      return `${priText}रेफ्रिजरेशन विफलता से खराब होने वाले उत्पाद जोखिम में — ${ch} चैनलों पर ${obs} रिपोर्टों द्वारा पुष्ट${capNote}।`;
    if (locale === 'kn')
      return `${priText}ರೆಫ್ರಿಜರೇಷನ್ ವಿಫಲತೆಯಿಂದ ಹಾಳಾಗುವ ಉತ್ಪನ್ನಗಳಿಗೆ ಅಪಾಯ — ${ch} ಚಾನೆಲ್‌ಗಳಲ್ಲಿ ${obs} ವರದಿಗಳಿಂದ ದೃಢೀಕರಿಸಲ್ಪಟ್ಟಿದೆ${capNote}.`;
    return `${priText}రిఫ్రిజిరేషన్ వైఫల్యం వల్ల పాడయ్యే ఉత్పత్తులకు ప్రమాదం — ${ch} ఛానెల్‌లలో ${obs} నివేదికల ద్వారా ధృవీకరించబడింది${capNote}.`;
  }

  // Severity issue pattern
  const sevIssueM = body.match(
    /^(critical|high|medium|low)\s+severity\s+(.+?)\s+issue\s+\((\d+)\s+reports?\s+on\s+(\d+)\s+channels?\)(.*)$/i,
  );
  if (sevIssueM) {
    const [, sevRaw, rawCat, obs, ch, tail] = sevIssueM;
    const sevWord = enumLabel(locale, 'severity', sevRaw.toLowerCase());
    const catKey = rawCat.trim().toLowerCase().replace(/\s+/g, '_');
    const catWord = localizedCategory(catKey, locale);
    const seenStoresM = tail.match(/seen at (\d+) stores/i);
    const storesCount = seenStoresM ? seenStoresM[1] : null;
    const corroboratedFlag = /corroborated across channels/i.test(tail);
    const lowConfFlag = /low classification confidence/i.test(tail);

    if (locale === 'hi') {
      let s = `${priText}${sevWord} गंभीरता की ${catWord} समस्या (${ch} चैनलों पर ${obs} रिपोर्ट)`;
      if (storesCount) s += `, ${storesCount} स्टोर में देखी गई`;
      if (corroboratedFlag) s += ', सामान्य बेसलाइन से असामान्य और बहु-चैनल पुष्ट';
      if (lowConfFlag) s += ' (कम वर्गीकरण विश्वास, मानवीय समीक्षा आवश्यक)';
      return `${s}।`;
    }
    if (locale === 'kn') {
      let s = `${priText}${sevWord} ತೀವ್ರತೆಯ ${catWord} ಸಮಸ್ಯೆ (${ch} ಚಾನೆಲ್‌ಗಳಲ್ಲಿ ${obs} ವರದಿಗಳು)`;
      if (storesCount) s += `, ${storesCount} ಮಳಿಗೆಗಳಲ್ಲಿ ಕಂಡುಬಂದಿದೆ`;
      if (corroboratedFlag) s += ', ಸಾಮಾನ್ಯ ಮಟ್ಟಕ್ಕಿಂತ ಅಸಹಜ ಮತ್ತು ಬಹು ಚಾನೆಲ್‌ಗಳಲ್ಲಿ ದೃಢೀಕೃತ';
      if (lowConfFlag) s += ' (ಕಡಿಮೆ ವಿಶ್ವಾಸ, ಮಾನವ ಪರಿಶೀಲನೆ ಅಗತ್ಯ)';
      return `${s}.`;
    }
    let s = `${priText}${sevWord} తీవ్రత కలిగిన ${catWord} సమస్య (${ch} ఛానెల్‌లలో ${obs} నివేదికలు)`;
    if (storesCount) s += `, ${storesCount} స్టోర్లలో గుర్తించబడింది`;
    if (corroboratedFlag) s += ', సాధారణ బేస్‌లైన్ కంటే అసాధారణం మరియు బహుళ ఛానెల్‌లలో ధృవీకరించబడింది';
    if (lowConfFlag) s += ' (తక్కువ విశ్వాసం, మానవ సమీక్ష అవసరం)';
    return `${s}.`;
  }

  // Informational
  const infoM = body.match(/^the feedback is (informational|unclear); no operational action is implied\.?$/i);
  if (infoM) {
    if (locale === 'hi') return `${priText}यह प्रतिक्रिया केवल सूचनात्मक है; किसी परिचालन कार्रवाई की आवश्यकता नहीं है।`;
    if (locale === 'kn') return `${priText}ಈ ಪ್ರತಿಕ್ರಿಯೆ ಮಾಹಿತಿಗಾಗಿ ಮಾತ್ರ; ಯಾವುದೇ ಕಾರ್ಯಾಚರಣೆ ಕ್ರಮ ಅಗತ್ಯವಿಲ್ಲ.`;
    return `${priText}ఈ అభిప్రాయం సమాచారం కోసం మాత్రమే; ఎలాంటి చర్య అవసరం లేదు.`;
  }

  // Generic token replacement fallback so no raw English fragments escape
  body = localizeIncidentTitle(body, locale);
  return `${priText}${body}`;
}

export function localizeSignalSummary(summary: string | null | undefined, locale: RivetLocale): string {
  if (!summary || locale === 'en') return summary ?? '';
  const m = summary.match(
    /^(\d+)\s+independent report\(s\) across (\d+) channel\(s\)\s+\(([^)]+)\)[^.]*?\.\s*Peak 24h count (\d+) vs expected ([\d.]+)\s+\((\w+)\s+baseline\)\.?/i,
  );
  if (m) {
    const [, obs, ch, channels, peak, exp, baseType] = m;
    if (locale === 'hi')
      return `${ch} चैनलों (${channels}) पर ${obs} स्वतंत्र रिपोर्टें। 24 घंटे का शिखर ${peak} बनाम अपेक्षित ${exp} (${baseType === 'store' ? 'स्टोर' : baseType} बेसलाइन)।`;
    if (locale === 'kn')
      return `${ch} ಚಾನೆಲ್‌ಗಳಲ್ಲಿ (${channels}) ${obs} ಸ್ವತಂತ್ರ ವರದಿಗಳು. 24 ಗಂಟೆಗಳ ಗರಿಷ್ಠ ${peak} (ನಿರೀಕ್ಷಿತ ${exp}, ${baseType === 'store' ? 'ಮಳಿಗೆ' : baseType} ಮೂಲಮಟ್ಟ).`;
    return `${ch} ఛానెల్‌లలో (${channels}) ${obs} స్వతంత్ర నివేదికలు. 24 గంటల గరిష్ట సంఖ్య ${peak} (అంచనా ${exp}, ${baseType === 'store' ? 'స్టోర్' : baseType} బేస్‌లైన్).`;
  }
  return localizePriorityReason(summary, locale);
}

export function localizeDepartment(dept: string | null | undefined, locale: RivetLocale): string {
  if (!dept || locale === 'en') return dept ?? '';
  const tr = getTranslations(locale);
  const direct = tr.enums.department[dept] ?? tr.enums.department[dept.toLowerCase()];
  if (direct) return direct;
  const k = dept.toLowerCase();
  if (k.includes('billing') || k.includes('pos') || k.includes('cash')) return tr.enums.department['Billing & POS'] ?? dept;
  if (k.includes('cold') || k.includes('refrig')) return tr.enums.department['Cold Chain'] ?? dept;
  if (k.includes('inventory') || k.includes('stock') || k.includes('shelf')) return tr.enums.department['Inventory'] ?? dept;
  if (k.includes('house') || k.includes('clean')) return tr.enums.department['Housekeeping'] ?? dept;
  if (k.includes('customer') || k.includes('front')) return tr.enums.department['Customer Service'] ?? dept;
  if (k.includes('maint') || k.includes('facil') || k.includes('hvac')) return tr.enums.department['Facilities'] ?? dept;
  if (k.includes('fulfill') || k.includes('deliv')) return tr.enums.department['Fulfillment'] ?? dept;
  if (k.includes('digital') || k.includes('app')) return tr.enums.department['Digital'] ?? dept;
  return tr.enums.department['Store Operations'] ?? dept;
}

export function localizeRoleDisplay(role: string | null | undefined, locale: RivetLocale): string {
  if (!role) return '';
  if (locale === 'en') {
    const clean: Record<string, string> = {
      admin: 'Company Admin',
      manager: 'Store Manager',
      analyst: 'Analyst',
      store_ops: 'Store Worker',
      viewer: 'Viewer',
    };
    return clean[role] ?? role;
  }
  const map: Record<'hi' | 'kn' | 'te', Record<string, string>> = {
    hi: { admin: 'कंपनी एडमिन', manager: 'स्टोर मैनेजर', analyst: 'विश्लेषक', store_ops: 'स्टोर कर्मी', viewer: 'दर्शक' },
    kn: { admin: 'ಕಂಪನಿ ಅಡ್ಮಿನ್', manager: 'ಸ್ಟೋರ್ ಮ್ಯಾನೇಜರ್', analyst: 'ವಿಶ್ಲೇಷಕ', store_ops: 'ಮಳಿಗೆ ಕಾರ್ಯಕರ್ತ', viewer: 'ವೀಕ್ಷಕ' },
    te: { admin: 'కంపెనీ అడ్మిన్', manager: 'స్టోర్ మేనేజర్', analyst: 'విశ్లేషకుడు', store_ops: 'స్టోర్ సిబ్బంది', viewer: 'వీక్షకుడు' },
  };
  return map[locale][role] ?? role;
}

export function localizeBrief(brief: OrchestratedBrief, locale: RivetLocale): OrchestratedBrief {
  if (locale === 'en') return brief;
  const tr = getTranslations(locale);
  const scopeLoc = localizeStoreName(brief.scopeLabel, locale)
    .replace(/\bAll regions\b/gi, tr.shell.allRegions)
    .replace(/\bAll stores\b/gi, tr.shell.allStores);

  const providerLoc =
    brief.mode === 'ai-assisted'
      ? tr.scout.aiAssistedNarrative
      : locale === 'hi'
        ? 'सत्यापित स्टोर रिकॉर्ड से सीधे गणना किए गए नियम-आधारित विश्लेषण (बाहरी अनुमान नहीं)।'
        : locale === 'kn'
          ? 'ದೃಢೀಕೃತ ಮಳಿಗೆ ದಾಖಲೆಗಳಿಂದ ನೇರವಾಗಿ ಲೆಕ್ಕಹಾಕಿದ ನಿಯಮ-ಆಧಾರಿತ ವಿಶ್ಲೇಷಣೆ (ಕಲ್ಪಿತ ಊಹೆಗಳಿಲ್ಲ).'
          : 'ధృవీకరించిన స్టోర్ రికార్డుల నుండి నేరుగా లెక్కించిన నియమ-ఆధారిత విశ్లేషణ.';

  return {
    ...brief,
    scopeLabel: scopeLoc,
    providerNote: providerLoc,
    questions: {
      ...brief.questions,
      whatIsHappening: localizePriorityReason(localizeIncidentTitle(brief.questions.whatIsHappening, locale), locale),
      whyDetected: localizeSignalSummary(brief.questions.whyDetected, locale),
      needsAttention: localizeRecommendedAction(localizePriorityReason(brief.questions.needsAttention, locale), locale),
      recommendedOwner: localizeStoreName(brief.questions.recommendedOwner, locale),
      supportingEvidence: {
        ...brief.questions.supportingEvidence,
        summary: localizeSignalSummary(brief.questions.supportingEvidence.summary, locale),
      },
    },
    epistemic: {
      ...brief.epistemic,
      observedFacts: brief.epistemic.observedFacts.map((f) => localizeSignalSummary(localizeIncidentTitle(f, locale), locale)),
      aiHypotheses: brief.epistemic.aiHypotheses.map((h) => ({
        ...h,
        text: localizeIncidentTitle(h.text, locale),
      })),
      recommendedActions: brief.epistemic.recommendedActions.map((a) => localizeRecommendedAction(a, locale)),
      mlPredictions: brief.epistemic.mlPredictions
        ? {
            ...brief.epistemic.mlPredictions,
            issueLabel: localizeIncidentTitle(brief.epistemic.mlPredictions.issueLabel, locale),
          }
        : null,
    },
  };
}

export function localizeStatusHeadline(
  locale: RivetLocale,
  p1Count: number,
  attentionStores: number,
  activeIncidents: number,
): string {
  if (locale === 'en') {
    if (p1Count > 0) return `${p1Count} urgent P1 incident${p1Count === 1 ? ' requires' : 's require'} immediate action.`;
    if (attentionStores > 0) return `${attentionStores} store${attentionStores === 1 ? ' requires' : 's require'} operational attention.`;
    if (activeIncidents > 0) return `${activeIncidents} active incident${activeIncidents === 1 ? '' : 's'} — none urgent right now.`;
    return 'All stores in scope are operating normally.';
  }
  if (locale === 'hi') {
    if (p1Count > 0) return `${p1Count} अत्यावश्यक P1 घटनाओं पर तुरंत कार्रवाई आवश्यक है।`;
    if (attentionStores > 0) return `${attentionStores} स्टोर पर परिचालन ध्यान देने की आवश्यकता है।`;
    if (activeIncidents > 0) return `${activeIncidents} सक्रिय घटनाएँ — अभी कोई तात्कालिक नहीं है।`;
    return 'दायरे के सभी स्टोर सामान्य रूप से चल रहे हैं।';
  }
  if (locale === 'kn') {
    if (p1Count > 0) return `${p1Count} ತುರ್ತು P1 ಘಟನೆಗಳಿಗೆ ತಕ್ಷಣದ ಕ್ರಮ ಅಗತ್ಯವಿದೆ.`;
    if (attentionStores > 0) return `${attentionStores} ಮಳಿಗೆಗಳಿಗೆ ಕಾರ್ಯಾಚರಣೆ ಗಮನ ಅಗತ್ಯವಿದೆ.`;
    if (activeIncidents > 0) return `${activeIncidents} ಸಕ್ರಿಯ ಘಟನೆಗಳು — ಸದ್ಯಕ್ಕೆ ಯಾವುದೂ ತುರ್ತು ಇಲ್ಲ.`;
    return 'ವ್ಯಾಪ್ತಿಯ ಎಲ್ಲಾ ಮಳಿಗೆಗಳು ಸಾಮಾನ್ಯವಾಗಿ ಕಾರ್ಯನಿರ್ವಹಿಸುತ್ತಿವೆ.';
  }
  if (p1Count > 0) return `${p1Count} అత్యవసర P1 ఘటనలపై తక్షణ చర్య అవసరం.`;
  if (attentionStores > 0) return `${attentionStores} స్టోర్లలో కార్యాచరణ శ్రద్ధ అవసరం.`;
  if (activeIncidents > 0) return `${activeIncidents} క్రియాశీల ఘటనలు — ప్రస్తుతం ఏవీ అత్యవసరం కావు.`;
  return 'పరిధిలోని అన్ని స్టోర్లు సాధారణంగా పనిచేస్తున్నాయి.';
}

export function localizeSharedCause(cause: string | null | undefined, locale: RivetLocale): string {
  if (!cause || locale === 'en') return cause ?? '';
  const m = cause.match(/Multiple branches independently mention similar symptoms \(([^)]+)\);\s*investigate shared ([^.]+)\.?/i);
  if (m) {
    const [, tokens] = m;
    if (locale === 'hi')
      return `कई शाखाएँ स्वतंत्र रूप से समान लक्षण बता रही हैं (${tokens}); साझा अपस्ट्रीम प्रक्रिया, प्रदाता या उपकरण की जाँच करें।`;
    if (locale === 'kn')
      return `ಹಲವು ಶಾಖೆಗಳು ಸ್ವತಂತ್ರವಾಗಿ ಒಂದೇ ರೀತಿಯ ಲಕ್ಷಣಗಳನ್ನು ವರದಿ ಮಾಡುತ್ತಿವೆ (${tokens}); ಸಾಮಾನ್ಯ ಪ್ರಕ್ರಿಯೆ, ಪೂರೈಕೆದಾರರು ಅಥವಾ ಉಪಕರಣವನ್ನು ಪರಿಶೀಲಿಸಿ.`;
    return `పలు శాఖలు స్వతంత్రంగా ఒకే విధమైన లక్షణాలను నివేదిస్తున్నాయి (${tokens}); ఉమ్మడి ప్రక్రియ, ప్రొవైడర్ లేదా పరికరాన్ని తనిఖీ చేయండి.`;
  }
  return localizeStoreName(cause, locale);
}

export function localizeRiskBadge(level: string, locale: RivetLocale): string {
  if (locale === 'en') return level;
  const k = level.trim().toLowerCase();
  const map: Record<'hi' | 'kn' | 'te', Record<string, string>> = {
    hi: { elevated: 'उच्च जोखिम', moderate: 'मध्यम', watch: 'निगरानी', strong: 'मज़बूत', high: 'उच्च', low: 'कम' },
    kn: { elevated: 'ಹೆಚ್ಚಿನ ಅಪಾಯ', moderate: 'ಮಧ್ಯಮ', watch: 'ನಿಗಾ', strong: 'ಬಲವಾದ', high: 'ಹೆಚ್ಚು', low: 'ಕಡಿಮೆ' },
    te: { elevated: 'అధిక ప్రమాదం', moderate: 'మధ్యస్థం', watch: 'నిఘా', strong: 'బలమైన', high: 'ఎక్కువ', low: 'తక్కువ' },
  };
  return map[locale][k] ?? level;
}

const STATE_TRANS: Record<string, { hi: string; kn: string; te: string }> = {
  'Jammu & Kashmir & Ladakh': { hi: 'जम्मू-कश्मीर एवं लद्दाख', kn: 'ಜಮ್ಮು-ಕಾಶ್ಮೀರ ಮತ್ತು ಲಡಾಖ್', te: 'జమ్మూ కాశ్మీర్ & లడఖ్' },
  'Punjab, Haryana & Himachal': { hi: 'पंजाब, हरियाणा एवं हिमाचल', kn: 'ಪಂಜಾಬ್, ಹರಿಯಾಣ ಮತ್ತು ಹಿಮಾಚಲ', te: 'పంజాబ్, హర్యానా & హిమాచల్' },
  'Delhi NCR': { hi: 'दिल्ली एनसीआर', kn: 'ದೆಹಲಿ ಎನ್‌ಸಿಆರ್', te: 'ఢిల్లీ ఎన్సీఆర్' },
  Rajasthan: { hi: 'राजस्थान', kn: 'ರಾಜಸ್ಥಾನ', te: 'రాజస్థాన్' },
  'Uttar Pradesh & Uttarakhand': { hi: 'उत्तर प्रदेश एवं उत्तराखंड', kn: 'ಉತ್ತರ ಪ್ರದೇಶ ಮತ್ತು ಉತ್ತರಾಖಂಡ', te: 'ఉత్తర ప్రదేశ్ & ఉత్తరాఖండ్' },
  'Bihar & Jharkhand': { hi: 'बिहार एवं झारखंड', kn: 'ಬಿಹಾರ ಮತ್ತು ಜಾರ್ಖಂಡ್', te: 'బీహార్ & జార్ఖండ్' },
  'West Bengal & Sikkim': { hi: 'पश्चिम बंगाल एवं सिक्किम', kn: 'ಪಶ್ಚಿಮ ಬಂಗಾಳ ಮತ್ತು ಸಿಕ್ಕಿಂ', te: 'పశ్చిమ బెంగాల్ & సిక్కిం' },
  'Assam & Northeast': { hi: 'असम एवं पूर्वोत्तर', kn: 'ಅಸ್ಸಾಂ ಮತ್ತು ಈಶಾನ್ಯ', te: 'అస్సాం & ఈశాన్య' },
  Gujarat: { hi: 'गुजरात', kn: 'ಗುಜರಾತ್', te: 'గుజರಾತ್' },
  'Madhya Pradesh': { hi: 'मध्य प्रदेश', kn: 'ಮಧ್ಯಪ್ರದೇಶ', te: 'మధ్య ప్రదేశ్' },
  'Chhattisgarh & Odisha': { hi: 'छत्तीसगढ़ एवं ओडिशा', kn: 'ಛತ್ತೀಸ್‌ಗಢ ಮತ್ತು ಒಡಿಶಾ', te: 'ఛత్తీస్‌గఢ్ & ఒడిశా' },
  'Maharashtra & Goa': { hi: 'महाराष्ट्र एवं गोवा', kn: 'ಮಹಾರಾಷ್ಟ್ರ ಮತ್ತು ಗೋವಾ', te: 'మహారాಷ್ಟ್ರ & గోవా' },
  Telangana: { hi: 'तेलंगाना', kn: 'ತೆಲಂಗಾಣ', te: 'తెలంగాణ' },
  'Andhra Pradesh': { hi: 'आंध्र प्रदेश', kn: 'ಆಂಧ್ರಪ್ರದೇಶ', te: 'ఆంధ్ర ప్రదేశ్' },
  Karnataka: { hi: 'कर्नाटक', kn: 'ಕರ್ನಾಟಕ', te: 'కర్ణాటಕ' },
  Kerala: { hi: 'केरल', kn: 'ಕೇರಳ', te: 'కేరళ' },
  'Tamil Nadu': { hi: 'तमिलनाडु', kn: 'ತಮಿಳುನಾಡು', te: 'తమిళనాడు' },
  Ladakh: { hi: 'लद्दाख', kn: 'ಲಡಾಖ್', te: 'లడఖ్' },
  'J & K': { hi: 'जम्मू-कश्मीर', kn: 'ಜಮ್ಮು-ಕಾಶ್ಮೀರ', te: 'జమ్మూ కాశ్మీర్' },
  Bihar: { hi: 'बिहार', kn: 'ಬಿಹಾರ', te: 'బీహార్' },
  'West Bengal': { hi: 'पश्चिम बंगाल', kn: 'ಪಶ್ಚಿಮ ಬಂಗಾಳ', te: 'పశ్చిమ బెంగాల్' },
  Odisha: { hi: 'ओडिशा', kn: 'ಒಡಿಶಾ', te: 'ఒడిశా' },
  Chhattisgarh: { hi: 'छत्तीसगढ़', kn: 'ಛತ್ತೀಸ್‌ಗಢ', te: 'ఛత్తీస్‌గఢ్' },
  Assam: { hi: 'असम', kn: 'ಅಸ್ಸಾಂ', te: 'ಅಸ್ಸಾಂ' },
};

export function localizeStateName(name: string, locale: RivetLocale): string {
  if (locale === 'en' || !name) return name;
  return STATE_TRANS[name]?.[locale] ?? localizeCityName(name, locale);
}

export function getGeoDrillUi(locale: RivetLocale) {
  if (locale === 'hi') {
    return {
      selectState: 'राज्य चुनें',
      districtWord: 'ज़िला',
      clickStateHint: 'ज़ूम करने के लिए राज्य चुनें · फिर ज़िला खोलें',
      backToState: 'राज्य दृश्य',
    };
  }
  if (locale === 'kn') {
    return {
      selectState: 'ರಾಜ್ಯ ಆಯ್ಕೆಮಾಡಿ',
      districtWord: 'ಜಿಲ್ಲೆ',
      clickStateHint: 'ಜೂಮ್ ಮಾಡಲು ರಾಜ್ಯ ಒತ್ತಿರಿ · ನಂತರ ಜಿಲ್ಲೆ ತೆರೆಯಿರಿ',
      backToState: 'ರಾಜ್ಯ ನೋಟ',
    };
  }
  if (locale === 'te') {
    return {
      selectState: 'రాష్ట్రాన్ని ఎంచుకోండి',
      districtWord: 'జిల్లా',
      clickStateHint: 'జూమ్ చేయడానికి రాష్ట్రాన్ని నొక్కండి · తర్వాత జిల్లా తెరవండి',
      backToState: 'రాష్ట్ర వీక్షణ',
    };
  }
  return {
    selectState: 'Select State',
    districtWord: 'District',
    clickStateHint: 'Click any state to enlarge · click a district cluster to spread stores',
    backToState: 'Back to state',
  };
}
