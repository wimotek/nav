import React, { useState } from 'react';
import { CheckCircle2, Database, Globe, Lock, Server, ShieldCheck } from 'lucide-react';
import { apiRequest, setAuthToken } from '../lib/api';
import type { PublicUser } from '../types/nav';
import { useToast } from './ToastProvider';

interface SetupWizardViewProps {
  isAlreadyInitialized: boolean;
  onCompleted: (user: PublicUser) => Promise<void>;
  onExitPreview?: () => void;
}

export function SetupWizardView({
  isAlreadyInitialized,
  onCompleted,
  onExitPreview,
}: SetupWizardViewProps) {
  const toast = useToast();
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);

  // Step 1: Database
  const [dbDriver, setDbDriver] = useState<'sqlite3' | 'mysql'>('sqlite3');
  const [dbDsn, setDbDsn] = useState('/data/nav.db');
  const [dbTesting, setDbTesting] = useState(false);

  // Step 2: Redis / SQL Cache fallback
  const [redisUrl, setRedisUrl] = useState('');
  const [redisTesting, setRedisTesting] = useState(false);

  // Step 3: Issuer URL & Site Name
  const [siteName, setSiteName] = useState('nav');
  const [issuerUrl, setIssuerUrl] = useState(
    typeof window !== 'undefined' ? window.location.origin : 'https://nav.example.com',
  );

  // Step 4: Super Admin
  const [adminUser, setAdminUser] = useState('owner');
  const [adminEmail, setAdminEmail] = useState('owner@acme.internal');
  const [adminPass, setAdminPass] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formErr, setFormErr] = useState<string | null>(null);

  const handleTestDb = async () => {
    setDbTesting(true);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/setup/test-db', {
        method: 'POST',
        body: { driver: dbDriver, dsn: dbDsn },
      });
      toast.success(res.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '数据库连接测试失败');
    } finally {
      setDbTesting(false);
    }
  };

  const handleTestRedis = async () => {
    setRedisTesting(true);
    try {
      const res = await apiRequest<{ ok: boolean; message: string }>('/api/setup/test-redis', {
        method: 'POST',
        body: { redis_url: redisUrl },
      });
      toast.success(res.message);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Redis 测试失败');
    } finally {
      setRedisTesting(false);
    }
  };

  const handleFinish = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormErr(null);
    if (adminPass.trim().length < 6) {
      setFormErr('超级管理员密码至少需要 6 个字符。');
      return;
    }
    setSubmitting(true);
    try {
      const res = await apiRequest<{ token: string; user: PublicUser }>('/api/setup/complete', {
        method: 'POST',
        body: {
          db_driver: dbDriver,
          db_dsn: dbDsn,
          redis_url: redisUrl,
          issuer_url: issuerUrl,
          site_name: siteName,
          admin_username: adminUser,
          admin_email: adminEmail,
          admin_password: adminPass,
        },
      });
      setAuthToken(res.token);
      toast.success('首次安装初始化完成并已永久锁定向导！');
      await onCompleted(res.user);
    } catch (err) {
      setFormErr(err instanceof Error ? err.message : '初始化失败');
    } finally {
      setSubmitting(false);
    }
  };

  const steps = [
    { num: 1 as const, label: '1. 数据库引擎', icon: <Database className="w-4 h-4" /> },
    { num: 2 as const, label: '2. 缓存加速', icon: <Server className="w-4 h-4" /> },
    { num: 3 as const, label: '3. 站点与 Issuer', icon: <Globe className="w-4 h-4" /> },
    { num: 4 as const, label: '4. 超级管理员与锁定', icon: <ShieldCheck className="w-4 h-4" /> },
  ];

  return (
    <div className="max-w-3xl mx-auto px-4 sm:px-6 py-10 space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-slate-900 dark:text-white tracking-tight">
            nav 首次运行安装向导
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            检测到 /data 尚未完成初始化，请完成以下 4 步配置；完成后系统将自动写入初始化锁防止被二次重装。
          </p>
        </div>
        {onExitPreview && (
          <button
            type="button"
            onClick={onExitPreview}
            className="px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            退出向导预览
          </button>
        )}
      </div>

      {/* Stepper */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
        {steps.map((s) => (
          <button
            key={s.num}
            type="button"
            onClick={() => setStep(s.num)}
            className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-semibold transition-colors ${
              step === s.num
                ? 'border-blue-600 bg-blue-50 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                : step > s.num
                  ? 'border-emerald-200 dark:border-emerald-900 bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400'
                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-slate-500'
            }`}
          >
            {step > s.num ? <CheckCircle2 className="w-4 h-4 shrink-0" /> : s.icon}
            <span className="truncate">{s.label}</span>
          </button>
        ))}
      </div>

      {/* Wizard Card */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 space-y-6">
        {step === 1 && (
          <div className="space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">选择持久化数据库模式</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                支持 SQLite3 WAL 并发防互锁模式与 MySQL 集群双模切换，并内置定期滚动备份。
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wiz-db-driver" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                数据库引擎
              </label>
              <select
                id="wiz-db-driver"
                value={dbDriver}
                onChange={(e) => {
                  const next = e.target.value as 'sqlite3' | 'mysql';
                  setDbDriver(next);
                  setDbDsn(next === 'sqlite3' ? '/data/nav.db' : 'nav:password@tcp(127.0.0.1:3306)/nav?parseTime=true');
                }}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              >
                <option value="sqlite3">SQLite3（单文件零依赖 · WAL 并发 + 写锁防互锁）</option>
                <option value="mysql">MySQL / MariaDB（高并发多节点部署）</option>
              </select>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wiz-db-dsn" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                数据文件路径 / DSN 连接串
              </label>
              <input
                id="wiz-db-dsn"
                type="text"
                value={dbDsn}
                onChange={(e) => setDbDsn(e.target.value)}
                className="ergo-input block px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                disabled={dbTesting}
                onClick={handleTestDb}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {dbTesting ? '测试中…' : '一键连接测试'}
              </button>
              <button
                type="button"
                onClick={() => setStep(2)}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
              >
                下一步：缓存配置
              </button>
            </div>
          </div>
        )}

        {step === 2 && (
          <div className="space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">配置 Redis 加速（可选）</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                留空跳过即可零依赖运行——系统将自动无缝回退至内置 SQL Cache，并在 Redis 故障时自动降级。
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wiz-redis" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Redis 连接地址（留空则启用 SQL Cache 自动回退）
              </label>
              <input
                id="wiz-redis"
                type="text"
                value={redisUrl}
                onChange={(e) => setRedisUrl(e.target.value)}
                placeholder="redis://:password@127.0.0.1:6379/0"
                className="ergo-input block px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="flex items-center flex-wrap gap-3 pt-2">
              <button
                type="button"
                onClick={() => setStep(1)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
              >
                上一步
              </button>
              <button
                type="button"
                disabled={redisTesting}
                onClick={handleTestRedis}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                {redisTesting ? '验证中…' : '测试连接 / 验证回退'}
              </button>
              <button
                type="button"
                onClick={() => setStep(3)}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
              >
                {redisUrl.trim() ? '下一步：站点地址' : '跳过并使用 SQL Cache'}
              </button>
            </div>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-5">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">配置外部访问地址 (Issuer URL)</h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                用于 OIDC / Wimotek OAuth 回调地址、MCP 接口声明及浏览器首页品牌展示。
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wiz-site" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                站点名称
              </label>
              <input
                id="wiz-site"
                type="text"
                value={siteName}
                onChange={(e) => setSiteName(e.target.value)}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wiz-issuer" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                外部访问地址 (Issuer URL)
              </label>
              <input
                id="wiz-issuer"
                type="url"
                value={issuerUrl}
                onChange={(e) => setIssuerUrl(e.target.value)}
                className="ergo-input block px-3 py-2 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setStep(2)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
              >
                上一步
              </button>
              <button
                type="button"
                onClick={() => setStep(4)}
                className="px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white"
              >
                下一步：创建超级管理员
              </button>
            </div>
          </div>
        )}

        {step === 4 && (
          <form onSubmit={handleFinish} className="space-y-4">
            <div>
              <h2 className="text-base font-semibold text-slate-900 dark:text-white">
                创建超级管理员 (Owner) 并锁定初始化
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                完成后向导将立即永久锁定，防止未授权二次重装。
              </p>
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wiz-user" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                超级管理员用户名
              </label>
              <input
                id="wiz-user"
                type="text"
                required
                value={adminUser}
                onChange={(e) => setAdminUser(e.target.value)}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wiz-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                管理员邮箱
              </label>
              <input
                id="wiz-email"
                type="email"
                required
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="wiz-pass" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                管理员密码（至少 6 位）
              </label>
              <input
                id="wiz-pass"
                type="password"
                required
                minLength={6}
                value={adminPass}
                onChange={(e) => setAdminPass(e.target.value)}
                placeholder="设置强密码"
                className="ergo-input block px-3 py-2 text-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100"
              />
            </div>

            {formErr && (
              <p role="alert" className="text-xs text-red-600 dark:text-red-400">
                {formErr}
              </p>
            )}

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                onClick={() => setStep(3)}
                className="px-4 py-2 text-xs font-medium rounded-lg border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300"
              >
                上一步
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold rounded-lg bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60"
              >
                <Lock className="w-3.5 h-3.5" />
                {submitting ? '正在初始化…' : '完成安装并锁定系统'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
