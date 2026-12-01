export function sendAccountCreatedWelcomeEmail(params: {
  email: string;
  name?: string;
  signupMethod?: 'email' | 'google';
  originUrl?: string;
}): Promise<{
  sent: boolean;
  skipped?: boolean;
  messageId?: string;
  reason?: string;
}>;
