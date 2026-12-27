import { test, expect, type Page } from '@playwright/test';

const mockDoctor = {
  id: 'doctor-1',
  email: 'dr.aylin@mammovisionai.com',
  full_name: 'Aylin Yılmaz',
  title: 'Uzm. Dr.',
  specialty: 'Radyoloji',
  hospital: 'Ankara Şehir Hastanesi',
};

async function mockDashboardApis(page: Page) {
  await page.route('**/api/**', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;

    if (path === '/api/auth/me') {
      return route.fulfill({ json: { doctor: mockDoctor } });
    }

    if (path === '/api/notifications') {
      return route.fulfill({ json: { unread_count: 0, notifications: [] } });
    }

    if (path === '/api/notifications/stream') {
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream',
        body: '',
      });
    }

    if (path === '/api/dashboard/summary') {
      return route.fulfill({
        json: {
          stats: {
            total_cases: 0,
            high_risk_count: 0,
            completed_count: 0,
            pending_count: 0,
          },
          recent_analyses: [],
        },
      });
    }

    if (path === '/api/patients') {
      return route.fulfill({ json: { patients: [] } });
    }

    if (path === '/api/analyses') {
      return route.fulfill({ json: { analyses: [] } });
    }

    return route.fulfill({ json: {} });
  });
}

test.describe('Giriş (Login) Ekranı', () => {
  test('Giriş ekranı bileşenleri görüntülenir ve şifre göster/gizle çalışır', async ({ page }) => {
    await page.goto('/login');

    await expect(
      page.getByRole('heading', { name: 'Hesabınıza giriş yapın' })
    ).toBeVisible();

    const emailInput = page.locator('#login-email');
    const passwordInput = page.locator('#login-password');

    await expect(emailInput).toBeVisible();
    await expect(passwordInput).toBeVisible();
    await expect(passwordInput).toHaveAttribute('type', 'password');

    // Şifre görünürlüğü aç/kapat
    await page.getByRole('button', { name: 'Şifreyi göster' }).click();
    await expect(passwordInput).toHaveAttribute('type', 'text');

    await page.getByRole('button', { name: 'Şifreyi gizle' }).click();
    await expect(passwordInput).toHaveAttribute('type', 'password');

    // Yardımcı bağlantılar
    await expect(page.getByRole('link', { name: 'Şifremi unuttum' })).toHaveAttribute(
      'href',
      '/forgot-password'
    );
    await expect(page.getByRole('link', { name: 'Kayıt olun' })).toHaveAttribute(
      'href',
      '/register'
    );
  });

  test('Hatalı e-posta veya şifre ile giriş yapılamaz ve hata mesajı gösterilir', async ({ page }) => {
    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 401,
        json: { error: 'E-posta veya şifre hatalı.' },
      });
    });

    await page.goto('/login');

    await page.locator('#login-email').fill('yanlis@example.com');
    await page.locator('#login-password').fill('YanlisSifre123!');
    await page.locator('#login-submit').click();

    await expect(page.getByRole('alert')).toHaveText('E-posta veya şifre hatalı.');
    await expect(page).toHaveURL(/\/login$/);

    const hasToken = await page.evaluate(
      () =>
        Boolean(localStorage.getItem('mammovisionai_token')) ||
        Boolean(sessionStorage.getItem('mammovisionai_token'))
    );
    expect(hasToken).toBe(false);
  });

  test('Geçerli doktor bilgileri ile giriş yapılır ve dashboard açılır', async ({ page }) => {
    await mockDashboardApis(page);

    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          token: 'valid-doctor-jwt-token',
          doctor: mockDoctor,
        },
      });
    });

    await page.goto('/login');

    await page.locator('#login-email').fill(mockDoctor.email);
    await page.locator('#login-password').fill('GucluSifre123!');
    await page.locator('#login-submit').click();

    await expect(page).toHaveURL(/\/dashboard$/);

    // "Beni hatırla" kapalı olduğu için oturum sessionStorage'da saklanır
    const storageState = await page.evaluate(() => ({
      sessionToken: sessionStorage.getItem('mammovisionai_token'),
      localToken: localStorage.getItem('mammovisionai_token'),
    }));
    expect(storageState.sessionToken).toBe('valid-doctor-jwt-token');
    expect(storageState.localToken).toBeNull();
  });

  test('Beni hatırla seçiliyken giriş yapıldığında oturum ve e-posta kalıcı saklanır', async ({ page }) => {
    await mockDashboardApis(page);

    await page.route('**/api/auth/login', async (route) => {
      await route.fulfill({
        status: 200,
        json: {
          token: 'remembered-doctor-jwt-token',
          doctor: mockDoctor,
        },
      });
    });

    await page.goto('/login');

    await page.locator('#login-email').fill(mockDoctor.email);
    await page.locator('#login-password').fill('GucluSifre123!');
    await page.locator('#login-remember').check();
    await page.locator('#login-submit').click();

    await expect(page).toHaveURL(/\/dashboard$/);

    const storageState = await page.evaluate(() => ({
      localToken: localStorage.getItem('mammovisionai_token'),
      rememberedEmail: localStorage.getItem('mammovisionai_remembered_email'),
    }));
    expect(storageState.localToken).toBe('remembered-doctor-jwt-token');
    expect(storageState.rememberedEmail).toBe(mockDoctor.email);
  });
});

test.describe('Doktor Yetkilendirme ve Erişim Kontrolü', () => {
  test('Oturum açmamış kullanıcı dashboard ve analiz sayfalarına erişemez', async ({ page }) => {
    const protectedPaths = [
      '/dashboard',
      '/dashboard/analyses',
      '/dashboard/patients',
      '/dashboard/profile',
    ];

    for (const protectedPath of protectedPaths) {
      await page.goto(protectedPath);
      await expect(page).toHaveURL(/\/login$/);
    }
  });

  test('Geçersiz doktor tokenı ile korumalı API çağrıldığında oturum temizlenir', async ({ page }) => {
    await page.route('**/api/**', async (route) => {
      await route.fulfill({
        status: 401,
        json: { error: 'Geçersiz veya bozuk token.' },
      });
    });

    // Geçersiz bir token'ı tek seferlik localStorage'a yaz
    await page.goto('/login');
    await page.evaluate(() => {
      localStorage.setItem('mammovisionai_token', 'sahte-gecersiz-token');
    });

    await page.goto('/dashboard/analyses');

    // 401 yanıtı sonrası apiFetch geçersiz oturumu otomatik temizler
    await expect
      .poll(async () =>
        page.evaluate(() => localStorage.getItem('mammovisionai_token'))
      )
      .toBeNull();

    // Sayfa yenilendiğinde artık giriş ekranına yönlendirilir
    await page.reload();
    await expect(page).toHaveURL(/\/login$/);
  });

  test('Backend API: Doktor tokenı olmadan veya geçersiz token ile analiz yapılamaz (401)', async ({ request }) => {
    // Sadece backend ayaktayken çalıştır (CI ortamında yalnızca frontend çalıştığı için atlanır)
    let backendAvailable = false;
    try {
      const health = await request.get('/api/analyses', { timeout: 3000 });
      backendAvailable = health.status() === 401;
    } catch {
      backendAvailable = false;
    }

    test.skip(!backendAvailable, 'Backend servisi çalışmadığı için canlı API yetki testi atlandı.');

    // 1) Token olmadan analiz oluşturma isteği -> 401
    const noTokenPost = await request.post('/api/analyses', {
      multipart: {
        patient_id: '00000000-0000-0000-0000-000000000000',
        laterality: 'Sol',
      },
    });
    expect(noTokenPost.status()).toBe(401);
    const noTokenBody = await noTokenPost.json();
    expect(noTokenBody.error).toContain('Yetkilendirme başarısız');

    // 2) Sahte / geçersiz token ile analiz oluşturma isteği -> 401
    const fakeTokenPost = await request.post('/api/analyses', {
      headers: {
        Authorization: 'Bearer sahte-doktor-olmayan-token',
      },
      multipart: {
        patient_id: '00000000-0000-0000-0000-000000000000',
        laterality: 'Sol',
      },
    });
    expect(fakeTokenPost.status()).toBe(401);
    const fakeTokenBody = await fakeTokenPost.json();
    expect(fakeTokenBody.error).toContain('Geçersiz veya bozuk token');

    // 3) Token olmadan analiz listesi isteği -> 401
    const noTokenGet = await request.get('/api/analyses');
    expect(noTokenGet.status()).toBe(401);
  });
});
