export function sendAccountCreatedWelcomeEmail(params: {
  email: string;
  name?: string;
  signupMethod?: 'email' | 'google';
  originUrl?: string;
}): Promise<{
  sent: boolean;
  skipped?: boolean;
  authFailed?: boolean;
  messageId?: string;
  reason?: string;
}>;

export function sendGmailOtpVerificationEmail(params: {
  email: string;
  name?: string;
  code: string;
  originUrl?: string;
}): Promise<{
  sent: boolean;
  skipped?: boolean;
  authFailed?: boolean;
  messageId?: string;
  reason?: string;
}>;
