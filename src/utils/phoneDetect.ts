export interface PhoneDetectionResult {
  valid: boolean;
  e164: string;
  normalizedLocal: string;
  countryName: string;
  dialCode: string;
  carrier?: string;
  error?: string;
}

const BD_CARRIER_PREFIXES: Record<string, string> = {
  '013': 'Grameenphone',
  '014': 'Banglalink',
  '015': 'Teletalk',
  '016': 'Airtel',
  '017': 'Grameenphone',
  '018': 'Robi',
  '019': 'Banglalink',
};

const COUNTRY_CODE_LABELS: [string, string][] = [
  ['+880', 'Bangladesh'],
  ['+971', 'UAE'],
  ['+966', 'Saudi Arabia'],
  ['+974', 'Qatar'],
  ['+965', 'Kuwait'],
  ['+968', 'Oman'],
  ['+973', 'Bahrain'],
  ['+91', 'India'],
  ['+92', 'Pakistan'],
  ['+60', 'Malaysia'],
  ['+65', 'Singapore'],
  ['+44', 'United Kingdom'],
  ['+61', 'Australia'],
  ['+49', 'Germany'],
  ['+33', 'France'],
  ['+81', 'Japan'],
  ['+82', 'South Korea'],
  ['+1', 'USA / Canada'],
];

export function detectAndValidatePhone(rawInput: string): PhoneDetectionResult {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) {
    return {
      valid: false,
      e164: '',
      normalizedLocal: '',
      countryName: '',
      dialCode: '',
      error: 'Phone number is required.',
    };
  }

  // Strip spaces, dashes, parentheses, dots
  const cleaned = trimmed.replace(/[\s\-().]/g, '');
  const hasPlus = cleaned.startsWith('+');
  const digits = cleaned.replace(/[^\d]/g, '');

  if (!digits || /[^\d+]/.test(cleaned) || (cleaned.slice(1).includes('+'))) {
    return {
      valid: false,
      e164: '',
      normalizedLocal: '',
      countryName: '',
      dialCode: '',
      error: 'Use digits only (e.g. 017XXXXXXXX or +88017XXXXXXXX).',
    };
  }

  // Bangladesh local format: 01[3-9]XXXXXXXX (11 digits)
  if (!hasPlus && /^01[3-9]\d{8}$/.test(digits)) {
    const prefix = digits.slice(0, 3);
    return {
      valid: true,
      e164: `+880${digits.slice(1)}`,
      normalizedLocal: digits,
      countryName: 'Bangladesh',
      dialCode: '+880',
      carrier: BD_CARRIER_PREFIXES[prefix] || 'Mobile',
    };
  }

  // Bangladesh without leading zero: 1[3-9]XXXXXXXX (10 digits)
  if (!hasPlus && /^1[3-9]\d{8}$/.test(digits)) {
    const local = `0${digits}`;
    const prefix = local.slice(0, 3);
    return {
      valid: true,
      e164: `+880${digits}`,
      normalizedLocal: local,
      countryName: 'Bangladesh',
      dialCode: '+880',
      carrier: BD_CARRIER_PREFIXES[prefix] || 'Mobile',
    };
  }

  // Bangladesh with 880: 8801[3-9]XXXXXXXX (13 digits)
  if (/^8801[3-9]\d{8}$/.test(digits)) {
    const local = `0${digits.slice(3)}`;
    const prefix = local.slice(0, 3);
    return {
      valid: true,
      e164: `+${digits}`,
      normalizedLocal: local,
      countryName: 'Bangladesh',
      dialCode: '+880',
      carrier: BD_CARRIER_PREFIXES[prefix] || 'Mobile',
    };
  }

  // Detect wrong Bangladesh attempt specifically for helpful feedback
  if (
    (!hasPlus && digits.startsWith('01')) ||
    digits.startsWith('880')
  ) {
    if (digits.startsWith('01') && digits.length === 11 && !/^01[3-9]/.test(digits)) {
      return {
        valid: false,
        e164: '',
        normalizedLocal: '',
        countryName: 'Bangladesh',
        dialCode: '+880',
        error: 'Invalid Bangladesh operator prefix (must start with 013–019).',
      };
    }
    return {
      valid: false,
      e164: '',
      normalizedLocal: '',
      countryName: 'Bangladesh',
      dialCode: '+880',
      error: 'Enter a complete 11-digit BD mobile number (e.g. 017XXXXXXXX).',
    };
  }

  // International E.164 format (+country + subscriber, 8-15 digits total)
  if (hasPlus && /^[1-9]\d{7,14}$/.test(digits)) {
    const e164 = `+${digits}`;
    const matched = COUNTRY_CODE_LABELS.find(([code]) => e164.startsWith(code));
    return {
      valid: true,
      e164,
      normalizedLocal: e164,
      countryName: matched ? matched[1] : 'International',
      dialCode: matched ? matched[0] : `+${digits.slice(0, 2)}`,
    };
  }

  return {
    valid: false,
    e164: '',
    normalizedLocal: '',
    countryName: '',
    dialCode: '',
    error: 'Enter a valid mobile number (01XXXXXXXXX or +country code).',
  };
}
