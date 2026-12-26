import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  ExternalLink,
  Eye,
  FileText,
  Flame,
  FolderOpen,
  Globe,
  KeyRound,
  Loader2,
  Lock,
  Paperclip,
  QrCode,
  RefreshCw,
  Send,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { apiRequest, getAuthToken } from '../lib/api';
import {
  buildDropShareUrl,
  copyRichHtmlToClipboard,
  copyTextToClipboard,
  formatDropBytes,
  formatRemainingTime,
  formatRetentionLabel,
} from '../lib/dropFormat';
import type {
  DropSummaryPayload,
  DropUploadInitResponse,
  PublicDropItem,
  PublicUser,
} from '../types/nav';
import { DropQrPopover, formatPickupCodeDisplay } from './DropQrPopover';
import { useToast } from './ToastProvider';

interface DropBoxModalProps {
  open: boolean;
  user: PublicUser | null;
  shortcutLabel: string;
  onClose: () => void;
  onOpenAuth: () => void;
  onOpenSharePage: (code: string) => void;
}

type ComposerMode = 'text' | 'file';
type ListFilter = 'all' | 'text' | 'file';

const RETENTION_PRESETS: Array<{ hours: number; label: string }> = [
  { hours: 1, label: '1 小时' },
  { hours: 6, label: '6 小时' },
  { hours: 24, label: '24 小时' },
  { hours: 72, label: '3 天' },
  { hours: 168, label: '7 天' },
  { hours: 720, label: '30 天' },
];

export const DropBoxModal: React.FC<DropBoxModalProps> = ({
  open,
  user,
  shortcutLabel,
  onClose,
  onOpenAuth,
  onOpenSharePage,
}) => {
  const toast = useToast();
  const pasteBoxRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const summarySeqRef = useRef(0);

  const [summary, setSummary] = useState<DropSummaryPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [mode, setMode] = useState<ComposerMode>('text');
  const [listFilter, setListFilter] = useState<ListFilter>('all');

  // Composer state
  const [plainText, setPlainText] = useState('');
  const [richHtml, setRichHtml] = useState('');
  const [preserveRich, setPreserveRich] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [dragActive, setDragActive] = useState(false);

  // Compact delivery options (advanced title/code/maxDownloads collapsed by default)
  const [isPublic, setIsPublic] = useState(true);
  const [burnAfterRead, setBurnAfterRead] = useState(false);
  const [accessPassword, setAccessPassword] = useState('');
  const [retentionHours, setRetentionHours] = useState<number>(24);
  const [selectedMountId, setSelectedMountId] = useState<number | ''>('');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [customTitle, setCustomTitle] = useState('');
  const [customCode, setCustomCode] = useState('');
  const [maxDownloads, setMaxDownloads] = useState<number>(0);

  // Global clipboard quick-paste auto-send preference
  const [quickPasteAutoSend, setQuickPasteAutoSend] = useState<boolean>(() => {
    try {
      return localStorage.getItem('nav.drop.quickPasteAutoSend') === '1';
    } catch {
      return false;
    }
  });

  // 6-digit pickup code quick resolver
  const [pickupInput, setPickupInput] = useState('');
  const [resolvingPickup, setResolvingPickup] = useState(false);

  // QR modal state
  const [qrItem, setQrItem] = useState<PublicDropItem | null>(null);

  // Chunked / presigned upload progress state
  const [uploadProgress, setUploadProgress] = useState<{
    uploadId: string;
    percent: number;
    uploadedChunks: number;
    totalChunks: number;
    channelLabel: string;
  } | null>(null);
  const uploadAbortRef = useRef<AbortController | null>(null);

  const [submitting, setSubmitting] = useState(false);
  const [lastCreated, setLastCreated] = useState<PublicDropItem | null>(null);
  const [copiedId, setCopiedId] = useState<number | 'latest' | 'pickup' | null>(null);

  // Preview & optional hidden edit/share settings state
  const [previewItem, setPreviewItem] = useState<PublicDropItem | null>(null);
  const [showInlineEdit, setShowInlineEdit] = useState(false);
  const [editTextDraft, setEditTextDraft] = useState('');
  const [editTitleDraft, setEditTitleDraft] = useState('');
  const [savingInlineEdit, setSavingInlineEdit] = useState(false);

  const [settingsItemId, setSettingsItemId] = useState<number | null>(null);
  const [settingsPublic, setSettingsPublic] = useState(true);
  const [settingsBurn, setSettingsBurn] = useState(false);
  const [settingsPassword, setSettingsPassword] = useState('');
  const [savingItemSettings, setSavingItemSettings] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  const guestTokenRef = useRef<string>('');
  const getGuestHeaders = useCallback((): Record<string, string> => {
    if (user) return {};
    if (!guestTokenRef.current) {
      try {
        guestTokenRef.current = sessionStorage.getItem('nav.drop.guestToken') || '';
      } catch {
        // ignore storage errors
      }
    }
    return guestTokenRef.current ? { 'X-Drop-Guest-Token': guestTokenRef.current } : {};
  }, [user]);

  const syncGuestToken = useCallback((token?: string) => {
    if (!token) return;
    guestTokenRef.current = token;
    try {
      sessionStorage.setItem('nav.drop.guestToken', token);
    } catch {
      // ignore storage errors
    }
  }, []);

  const applyLatestSummary = useCallback((next: DropSummaryPayload | undefined) => {
    if (!next) return;
    summarySeqRef.current += 1;
    setSummary(next);
  }, []);

  const fetchSummary = useCallback(async () => {
    const seq = ++summarySeqRef.current;
    setLoading(true);
    try {
      const data = await apiRequest<DropSummaryPayload>('/api/drop/summary', {
        headers: getGuestHeaders(),
      });
      if (seq !== summarySeqRef.current) return;
      syncGuestToken(data.guest_token);
      setSummary(data);
      setRetentionHours((prev) => {
        if (prev && data.limits.max_retention_hours && prev <= data.limits.max_retention_hours) {
          return prev;
        }
        return data.limits.default_retention_hours || 6;
      });
      if (data.is_guest) {
        setIsPublic(true);
      } else if (!data.limits.allow_public_share) {
        setIsPublic(false);
      }
      if (data.active_mount) {
        setSelectedMountId((prev) => (prev === '' ? data.active_mount!.id : prev));
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载投递盒子失败');
    } finally {
      setLoading(false);
    }
  }, [getGuestHeaders, syncGuestToken, toast]);

  useEffect(() => {
    if (open) {
      void fetchSummary();
    }
  }, [open, user, fetchSummary]);

  // Escape closes QR / preview first, then modal
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (qrItem) {
          setQrItem(null);
        } else if (previewItem) {
          setPreviewItem(null);
          setShowInlineEdit(false);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, qrItem, previewItem, onClose]);

  const toggleQuickPasteAutoSend = () => {
    setQuickPasteAutoSend((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('nav.drop.quickPasteAutoSend', next ? '1' : '0');
      } catch {
        // ignore storage errors
      }
      toast.info(next ? '已开启「粘贴即投」：剪贴板粘贴后自动上传并复制链接' : '已关闭「粘贴即投」');
      return next;
    });
  };

  const handlePickupLookup = async (rawCode?: string) => {
    const clean = String(rawCode ?? pickupInput).replace(/\D/g, '').slice(0, 6);
    if (clean.length !== 6) {
      toast.error('请输入 6 位数字取件码');
      return;
    }
    setResolvingPickup(true);
    try {
      const res = await apiRequest<{ share_code: string; title: string }>(
        `/api/drop/pickup/${encodeURIComponent(clean)}`,
      );
      setPickupInput('');
      onClose();
      onOpenSharePage(res.share_code);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '取件码无效或已销毁');
    } finally {
      setResolvingPickup(false);
    }
  };

  const retentionOptions = useMemo(() => {
    const maxH = summary?.limits.max_retention_hours || 720;
    const base = RETENTION_PRESETS.filter((p) => p.hours <= maxH);
    const defH = summary?.limits.default_retention_hours;
    if (defH && !base.some((b) => b.hours === defH)) {
      base.push({ hours: defH, label: formatRetentionLabel(defH) });
      base.sort((a, b) => a.hours - b.hours);
    }
    return base.length > 0 ? base : [{ hours: maxH, label: formatRetentionLabel(maxH) }];
  }, [summary]);

  const filteredItems = useMemo(() => {
    const list = summary?.items || [];
    if (listFilter === 'all') return list;
    return list.filter((i) => i.kind === listFilter);
  }, [summary, listFilter]);

  const resetComposer = () => {
    setPlainText('');
    setRichHtml('');
    setPreserveRich(false);
    if (pasteBoxRef.current) {
      pasteBoxRef.current.innerHTML = '';
    }
    setSelectedFile(null);
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
    setAccessPassword('');
    setBurnAfterRead(false);
    setCustomTitle('');
    setCustomCode('');
    setMaxDownloads(0);
  };

  const normalizeClipboardFile = (rawFile: File): File => {
    if (rawFile.name && rawFile.name !== 'image.png' && rawFile.name !== 'blob') {
      return rawFile;
    }
    const ext = rawFile.type.includes('jpeg')
      ? 'jpg'
      : rawFile.type.includes('webp')
        ? 'webp'
        : rawFile.type.includes('gif')
          ? 'gif'
          : 'png';
    const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14);
    return new File([rawFile], `clipboard-${stamp}.${ext}`, {
      type: rawFile.type || 'image/png',
    });
  };

  const handleSubmitTextDirect = useCallback(
    async (override?: { text: string; html: string; isRich: boolean; autoCopyLink?: boolean }) => {
      const textToSend = (override ? override.text : (pasteBoxRef.current?.innerText ?? plainText)).trimEnd();
      const useRich = override ? override.isRich : preserveRich;
      const htmlToSend = useRich ? (override ? override.html : (pasteBoxRef.current?.innerHTML ?? richHtml)) : '';
      if (!textToSend.trim() && !htmlToSend.trim()) {
        toast.error('请先粘贴或输入要投递的文字内容');
        return;
      }
      setSubmitting(true);
      try {
        const res = await apiRequest<{ item: PublicDropItem; summary: DropSummaryPayload }>('/api/drop/text', {
          method: 'POST',
          headers: getGuestHeaders(),
          body: {
            title: customTitle.trim() || undefined,
            text_content: textToSend,
            html_content: useRich ? htmlToSend : '',
            text_format: useRich && htmlToSend.trim() ? 'rich_html' : 'plain',
            mount_id: selectedMountId || undefined,
            is_public: !user ? true : isPublic,
            access_password: !user || isPublic ? accessPassword.trim() : '',
            burn_after_read: burnAfterRead,
            share_code: user ? customCode.trim() || undefined : undefined,
            expires_in_hours: retentionHours,
            max_downloads: burnAfterRead ? 1 : maxDownloads,
          },
        });
        syncGuestToken(res.summary.guest_token);
        applyLatestSummary(res.summary);
        setLastCreated(res.item);
        resetComposer();
        if (override?.autoCopyLink) {
          const url = buildDropShareUrl(res.item.share_code);
          await copyTextToClipboard(url);
          toast.success(`已自动投递并复制分享链接（取件码 ${res.item.pickup_code}）`);
        } else {
          toast.success(
            burnAfterRead
              ? `文字已投递（阅后即焚 · 取件码 ${res.item.pickup_code}）`
              : `文字已投递（取件码 ${res.item.pickup_code}）`,
          );
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '文字投递失败');
      } finally {
        setSubmitting(false);
      }
    },
    [
      user,
      plainText,
      preserveRich,
      richHtml,
      customTitle,
      selectedMountId,
      isPublic,
      accessPassword,
      burnAfterRead,
      customCode,
      retentionHours,
      maxDownloads,
      getGuestHeaders,
      syncGuestToken,
      toast,
    ],
  );

  const handleSubmitText = () => handleSubmitTextDirect();

  const handleCancelUpload = async () => {
    uploadAbortRef.current?.abort();
    const activeId = uploadProgress?.uploadId;
    setUploadProgress(null);
    setSubmitting(false);
    if (activeId) {
      try {
        await apiRequest(`/api/drop/uploads/${encodeURIComponent(activeId)}`, {
          method: 'DELETE',
          headers: getGuestHeaders(),
        });
      } catch {
        // ignore cancel race
      }
      toast.info('已取消本次分片上传');
    }
  };

  const handleSubmitFileDirect = useCallback(
    async (fileOverride?: File, autoCopyLink = false) => {
      const targetFile = fileOverride ?? selectedFile;
      if (!targetFile) {
        toast.error('请先选择或拖入要投递的文件');
        return;
      }

      // Client-side extension safety pre-check (server enforces authoritatively)
      const blockedExts = summary?.policy_hints?.blocked_extensions || [];
      const lowerName = (targetFile.name || '').toLowerCase();
      const matchedBlocked = blockedExts.find((ext) => lowerName.endsWith(ext.toLowerCase()));
      if (matchedBlocked) {
        toast.error(`安全策略禁止上传 ${matchedBlocked} 类型的可执行或脚本文件`);
        return;
      }

      const maxMb = summary?.limits.max_file_mb || 0;
      if (maxMb > 0 && targetFile.size > maxMb * 1024 * 1024) {
        toast.error(`文件超出当前等级单文件限制（最大 ${maxMb} MB）`);
        return;
      }

      const maxTotalMb = summary?.limits.max_total_mb || 0;
      const usedBytes = summary?.usage.total_bytes || 0;
      if (maxTotalMb > 0 && usedBytes + targetFile.size > maxTotalMb * 1024 * 1024) {
        toast.error(`累计存储将超出个人总配额（上限 ${maxTotalMb} MB），请先清理旧文件`);
        return;
      }

      const chunkBytes = Math.max(128, summary?.policy_hints?.chunk_size_kb || 512) * 1024;
      const chosenMount = summary?.mounts.find((m) => m.id === Number(selectedMountId)) || summary?.active_mount;
      const useChunkedProtocol =
        targetFile.size > chunkBytes || chosenMount?.driver === 's3' || chosenMount?.driver === 'webdav';

      setSubmitting(true);
      const token = getAuthToken();

      if (useChunkedProtocol) {
        const abortCtrl = new AbortController();
        uploadAbortRef.current = abortCtrl;
        let currentUploadId = '';
        try {
          const init = await apiRequest<DropUploadInitResponse>('/api/drop/uploads/init', {
            method: 'POST',
            headers: getGuestHeaders(),
            body: {
              filename: targetFile.name || 'upload.bin',
              mime_type: targetFile.type || 'application/octet-stream',
              total_size: targetFile.size,
              title: customTitle.trim() || undefined,
              mount_id: selectedMountId || undefined,
              is_public: !user ? true : isPublic,
              access_password: !user || isPublic ? accessPassword.trim() : '',
              burn_after_read: burnAfterRead,
              share_code: user ? customCode.trim() || undefined : undefined,
              expires_in_hours: retentionHours,
              max_downloads: burnAfterRead ? 1 : maxDownloads,
              chunk_size: chunkBytes,
            },
          });
          currentUploadId = init.upload_id;
          const channelLabel =
            init.direct_mode === 's3_presigned_sim'
              ? 'S3/R2 预签名分片直传'
              : init.direct_mode === 'webdav_chunked_sim'
                ? 'WebDAV 分片传输'
                : '分片断点续传';

          setUploadProgress({
            uploadId: init.upload_id,
            percent: 0,
            uploadedChunks: 0,
            totalChunks: init.total_chunks,
            channelLabel,
          });

          const uploadedSet = new Set<number>(init.uploaded_chunks || []);
          for (let i = 0; i < init.total_chunks; i++) {
            if (abortCtrl.signal.aborted) return;
            if (uploadedSet.has(i)) continue;
            const start = i * init.chunk_size;
            const end = Math.min(targetFile.size, start + init.chunk_size);
            const sliceBuf = await targetFile.slice(start, end).arrayBuffer();

            let chunkOk = false;
            let lastErr = '';
            for (let attempt = 0; attempt < 3; attempt++) {
              const headers: Record<string, string> = {
                'Content-Type': 'application/octet-stream',
                ...getGuestHeaders(),
              };
              if (token) headers['Authorization'] = `Bearer ${token}`;
              const resp = await fetch(
                `/api/drop/uploads/${encodeURIComponent(init.upload_id)}/chunk/${i}`,
                {
                  method: 'PUT',
                  credentials: 'include',
                  headers,
                  body: sliceBuf,
                  signal: abortCtrl.signal,
                },
              );
              if (resp.ok) {
                chunkOk = true;
                break;
              }
              const errJson = await resp.json().catch(() => ({}));
              lastErr = errJson.error || `分片 ${i + 1} 上传失败 (${resp.status})`;
            }
            if (!chunkOk) {
              throw new Error(lastErr || '分片上传失败');
            }
            uploadedSet.add(i);
            const doneCount = uploadedSet.size;
            setUploadProgress({
              uploadId: init.upload_id,
              percent: Math.min(99, Math.round((doneCount / init.total_chunks) * 100)),
              uploadedChunks: doneCount,
              totalChunks: init.total_chunks,
              channelLabel,
            });
          }

          if (abortCtrl.signal.aborted) return;
          const completed = await apiRequest<{ item: PublicDropItem; summary: DropSummaryPayload }>(
            `/api/drop/uploads/${encodeURIComponent(init.upload_id)}/complete`,
            { method: 'POST', headers: getGuestHeaders() },
          );
          syncGuestToken(completed.summary.guest_token);
          applyLatestSummary(completed.summary);
          setLastCreated(completed.item);
          setUploadProgress(null);
          resetComposer();
          if (autoCopyLink) {
            await copyTextToClipboard(buildDropShareUrl(completed.item.share_code));
            toast.success(`文件已自动投递并复制链接（取件码 ${completed.item.pickup_code}）`);
          } else {
            toast.success(`文件已投递至 ${completed.item.virtual_path}（取件码 ${completed.item.pickup_code}）`);
          }
        } catch (err) {
          if (abortCtrl.signal.aborted) return;
          if (currentUploadId) {
            void apiRequest(`/api/drop/uploads/${encodeURIComponent(currentUploadId)}`, {
              method: 'DELETE',
              headers: getGuestHeaders(),
            }).catch(() => {});
          }
          setUploadProgress(null);
          toast.error(err instanceof Error ? err.message : '分片上传失败');
        } finally {
          uploadAbortRef.current = null;
          setSubmitting(false);
        }
        return;
      }

      // Fast single-shot upload for small local files
      try {
        const headers: Record<string, string> = {
          'Content-Type': 'application/octet-stream',
          'X-Drop-Filename': encodeURIComponent(targetFile.name || 'upload.bin'),
          'X-Drop-Mime': encodeURIComponent(targetFile.type || 'application/octet-stream'),
          'X-Drop-Public': !user || isPublic ? 'true' : 'false',
          'X-Drop-Burn': burnAfterRead ? 'true' : 'false',
          'X-Drop-Expires-Hours': String(retentionHours),
          'X-Drop-Max-Downloads': String(burnAfterRead ? 1 : maxDownloads || 0),
          ...getGuestHeaders(),
        };
        if (customTitle.trim()) headers['X-Drop-Title'] = encodeURIComponent(customTitle.trim());
        if (selectedMountId) headers['X-Drop-Mount-Id'] = String(selectedMountId);
        if ((!user || isPublic) && accessPassword.trim()) {
          headers['X-Drop-Password'] = encodeURIComponent(accessPassword.trim());
        }
        if (user && customCode.trim()) headers['X-Drop-Share-Code'] = encodeURIComponent(customCode.trim());
        if (token) headers['Authorization'] = `Bearer ${token}`;

        const buf = await targetFile.arrayBuffer();
        const resp = await fetch('/api/drop/file', {
          method: 'POST',
          credentials: 'include',
          headers,
          body: buf,
        });
        const data = await resp.json().catch(() => ({}));
        if (!resp.ok) {
          throw new Error(data.error || `上传失败 (${resp.status})`);
        }
        syncGuestToken(data.summary?.guest_token);
        applyLatestSummary(data.summary);
        setLastCreated(data.item);
        resetComposer();
        if (autoCopyLink) {
          await copyTextToClipboard(buildDropShareUrl(data.item.share_code));
          toast.success(`文件已自动投递并复制链接（取件码 ${data.item.pickup_code}）`);
        } else {
          toast.success(`文件已投递至 ${data.item.virtual_path}（取件码 ${data.item.pickup_code}）`);
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '文件投递失败');
      } finally {
        setSubmitting(false);
      }
    },
    [
      user,
      selectedFile,
      summary,
      selectedMountId,
      customTitle,
      isPublic,
      accessPassword,
      burnAfterRead,
      customCode,
      retentionHours,
      maxDownloads,
      getGuestHeaders,
      syncGuestToken,
      toast,
    ],
  );

  const handleSubmitFile = () => handleSubmitFileDirect();

  const processClipboardData = useCallback(
    (dt: DataTransfer, source: 'textbox' | 'global') => {
      // 1. Pasted image / file -> auto-switch to File mode (and quick-send if enabled)
      if (dt.files && dt.files.length > 0) {
        const rawFile = dt.files[0];
        if (rawFile && rawFile.size > 0) {
          const normalized = normalizeClipboardFile(rawFile);
          setSelectedFile(normalized);
          setMode('file');
          if (quickPasteAutoSend && !submitting) {
            void handleSubmitFileDirect(normalized, true);
          } else {
            toast.info(`已捕获剪贴板文件「${normalized.name}」，按 Ctrl+Enter 即可投递`);
          }
          return true;
        }
      }

      const html = dt.getData('text/html');
      const text = dt.getData('text/plain');
      if (html && html.trim()) {
        const stripped = html
          .replace(/<(script|style|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
          .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
        setMode('text');
        if (pasteBoxRef.current) {
          pasteBoxRef.current.innerHTML = stripped;
        }
        const extractedText = (pasteBoxRef.current?.innerText || text || '').trimEnd();
        setRichHtml(stripped);
        setPlainText(extractedText);
        setPreserveRich(true);
        if (quickPasteAutoSend && !submitting) {
          void handleSubmitTextDirect({
            text: extractedText,
            html: stripped,
            isRich: true,
            autoCopyLink: true,
          });
        } else if (source === 'global') {
          toast.info('已从剪贴板填入富文本（保留原始格式）');
        }
        return true;
      }

      if (text) {
        setMode('text');
        const nextText = source === 'textbox' && plainText ? `${plainText}\n${text}` : text;
        if (pasteBoxRef.current) {
          pasteBoxRef.current.textContent = nextText;
        }
        setPlainText(nextText);
        setRichHtml('');
        setPreserveRich(false);
        if (quickPasteAutoSend && !submitting) {
          void handleSubmitTextDirect({
            text: nextText,
            html: '',
            isRich: false,
            autoCopyLink: true,
          });
        } else if (source === 'global') {
          toast.info('已从剪贴板填入文字，按 Ctrl+Enter 即可投递');
        }
        return true;
      }

      return false;
    },
    [plainText, quickPasteAutoSend, submitting, handleSubmitFileDirect, handleSubmitTextDirect, toast],
  );

  // Global Ctrl+V clipboard quick-drop while DropBox modal is open (works for both logged-in & guest!)
  useEffect(() => {
    const canCompose = Boolean(user || summary?.guest_enabled !== false);
    if (!open || !canCompose || qrItem) return;
    const onWindowPaste = (e: ClipboardEvent) => {
      const target = e.target instanceof HTMLElement ? e.target : null;
      if (target) {
        if (pasteBoxRef.current && pasteBoxRef.current.contains(target)) return;
        const tag = target.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable) {
          return;
        }
      }
      if (!e.clipboardData) return;
      const handled = processClipboardData(e.clipboardData, 'global');
      if (handled) {
        e.preventDefault();
      }
    };
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !submitting) {
        const target = e.target as HTMLElement | null;
        if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA') return;
        if (mode === 'file' && selectedFile) {
          e.preventDefault();
          void handleSubmitFileDirect();
        } else if (mode === 'text' && (plainText.trim() || richHtml.trim())) {
          e.preventDefault();
          void handleSubmitTextDirect();
        }
      }
    };
    window.addEventListener('paste', onWindowPaste);
    window.addEventListener('keydown', onWindowKeyDown);
    return () => {
      window.removeEventListener('paste', onWindowPaste);
      window.removeEventListener('keydown', onWindowKeyDown);
    };
  }, [
    open,
    user,
    summary?.guest_enabled,
    qrItem,
    mode,
    selectedFile,
    plainText,
    richHtml,
    submitting,
    processClipboardData,
    handleSubmitFileDirect,
    handleSubmitTextDirect,
  ]);

  const handlePasteInTextBox = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const dt = e.clipboardData;
    if (!dt) return;
    if (processClipboardData(dt, 'textbox')) {
      e.preventDefault();
    }
  };

  const handleInputTextBox = () => {
    if (!pasteBoxRef.current) return;
    const text = pasteBoxRef.current.innerText || '';
    setPlainText(text);
    if (preserveRich) {
      setRichHtml(pasteBoxRef.current.innerHTML || '');
    }
  };

  const handleConvertToPlain = () => {
    const text = pasteBoxRef.current?.innerText || plainText;
    if (pasteBoxRef.current) {
      pasteBoxRef.current.textContent = text;
    }
    setPlainText(text);
    setRichHtml('');
    setPreserveRich(false);
  };

  const handleCopyShareLink = async (item: PublicDropItem, marker: number | 'latest') => {
    const url = buildDropShareUrl(item.share_code);
    const ok = await copyTextToClipboard(url);
    if (ok) {
      setCopiedId(marker);
      setTimeout(() => setCopiedId((cur) => (cur === marker ? null : cur)), 1800);
      toast.success(
        item.has_password ? '已复制加密分享链接（访客需输入密码解锁）' : '已复制共享访问链接',
      );
    } else {
      toast.error('复制失败，请手动复制链接');
    }
  };

  const handleDeleteItem = async (item: PublicDropItem) => {
    setDeletingId(item.id);
    try {
      const res = await apiRequest<{ ok: boolean; summary: DropSummaryPayload }>(`/api/drop/items/${item.id}`, {
        method: 'DELETE',
        headers: getGuestHeaders(),
      });
      syncGuestToken(res.summary.guest_token);
      applyLatestSummary(res.summary);
      if (previewItem?.id === item.id) setPreviewItem(null);
      if (lastCreated?.id === item.id) setLastCreated(null);
      toast.success(`已删除「${item.title}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '删除失败');
    } finally {
      setDeletingId(null);
    }
  };

  const openItemSettings = (item: PublicDropItem) => {
    if (settingsItemId === item.id) {
      setSettingsItemId(null);
      return;
    }
    setSettingsItemId(item.id);
    setSettingsPublic(item.is_public);
    setSettingsBurn(item.burn_after_read);
    setSettingsPassword('');
  };

  const handleSaveItemSettings = async (item: PublicDropItem, clearPassword = false) => {
    setSavingItemSettings(true);
    try {
      const res = await apiRequest<{ item: PublicDropItem; summary: DropSummaryPayload }>(
        `/api/drop/items/${item.id}`,
        {
          method: 'PATCH',
          headers: getGuestHeaders(),
          body: {
            is_public: !user ? true : settingsPublic,
            burn_after_read: settingsBurn,
            ...(clearPassword
              ? { clear_password: true }
              : settingsPassword.trim()
                ? { access_password: settingsPassword.trim() }
                : {}),
          },
        },
      );
      syncGuestToken(res.summary.guest_token);
      applyLatestSummary(res.summary);
      if (previewItem?.id === item.id) setPreviewItem(res.item);
      setSettingsItemId(null);
      setSettingsPassword('');
      toast.success('分享权限已更新');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新设置失败');
    } finally {
      setSavingItemSettings(false);
    }
  };

  const handleSaveInlineTextEdit = async () => {
    if (!previewItem) return;
    setSavingInlineEdit(true);
    try {
      const res = await apiRequest<{ item: PublicDropItem; summary: DropSummaryPayload }>(
        `/api/drop/items/${previewItem.id}`,
        {
          method: 'PATCH',
          headers: getGuestHeaders(),
          body: {
            title: editTitleDraft.trim() || previewItem.title,
            text_content: editTextDraft,
            html_content: '',
          },
        },
      );
      syncGuestToken(res.summary.guest_token);
      applyLatestSummary(res.summary);
      setPreviewItem(res.item);
      setShowInlineEdit(false);
      toast.success('文字内容已更新');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '保存修改失败');
    } finally {
      setSavingInlineEdit(false);
    }
  };

  const handleOwnerDownload = (item: PublicDropItem) => {
    const token = getAuthToken();
    const guestHeaders = getGuestHeaders();
    const url = `/api/drop/items/${item.id}/download`;
    if (token || Object.keys(guestHeaders).length > 0) {
      const headers: Record<string, string> = { ...guestHeaders };
      if (token) headers['Authorization'] = `Bearer ${token}`;
      void fetch(url, {
        credentials: 'include',
        headers,
      })
        .then(async (resp) => {
          if (!resp.ok) throw new Error('下载失败');
          const blob = await resp.blob();
          const objUrl = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = objUrl;
          a.download = item.original_filename || 'download.bin';
          document.body.appendChild(a);
          a.click();
          a.remove();
          URL.revokeObjectURL(objUrl);
        })
        .catch(() => toast.error('文件下载失败'));
    } else {
      window.location.assign(url);
    }
  };

  if (!open) return null;

  const dailyLabel = summary
    ? summary.limits.daily_limit > 0
      ? `今日 ${summary.usage.today_count}/${summary.limits.daily_limit} 次`
      : `今日 ${summary.usage.today_count} 次 · 不限`
    : '';
  const sizeLimitLabel = summary
    ? summary.limits.max_file_mb > 0
      ? `单文件 ≤ ${summary.limits.max_file_mb} MB`
      : '单文件不限'
    : '';

  return (
    <div
      data-testid="drop-box-modal"
      role="dialog"
      aria-modal="true"
      aria-label="远程投递盒子"
      className="fixed inset-0 z-[70] bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-5xl max-h-[88vh] rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-2xl flex flex-col overflow-hidden">
        {/* Clean Minimal Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5">
              <h2 className="text-base font-semibold text-slate-900 dark:text-white whitespace-nowrap">
                远程投递盒子
              </h2>
              {!user && (
                <span
                  data-testid="drop-guest-mode-label"
                  className="text-xs font-medium text-blue-600 dark:text-blue-400 whitespace-nowrap"
                >
                  访客免登模式
                </span>
              )}
              {summary && (
                <span className="hidden sm:inline text-xs font-mono text-slate-500 dark:text-slate-400 truncate">
                  {summary.user_dir}
                </span>
              )}
            </div>
            {summary && (
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400 mt-0.5 tabular-nums">
                <span>{dailyLabel}</span>
                <span aria-hidden="true">·</span>
                <span>{sizeLimitLabel}</span>
                <span aria-hidden="true">·</span>
                <span>
                  活跃 {summary.usage.active_count}
                  {summary.limits.max_active_items > 0 ? `/${summary.limits.max_active_items}` : ''} 项
                </span>
                <span aria-hidden="true">·</span>
                <span
                  data-testid="drop-total-quota"
                  className={
                    summary.limits.max_total_mb > 0 &&
                    summary.usage.total_bytes >= summary.limits.max_total_mb * 1024 * 1024 * 0.85
                      ? 'text-amber-600 dark:text-amber-400 font-medium'
                      : ''
                  }
                >
                  总空间 {formatDropBytes(summary.usage.total_bytes)}
                  {summary.limits.max_total_mb > 0 ? ` / ${summary.limits.max_total_mb} MB` : ''}
                </span>
                {!user && (
                  <>
                    <span aria-hidden="true">·</span>
                    <button
                      type="button"
                      onClick={() => {
                        onClose();
                        onOpenAuth();
                      }}
                      className="text-blue-600 dark:text-blue-400 hover:underline font-medium whitespace-nowrap"
                    >
                      登录解锁更高额度
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <form
              data-testid="drop-pickup-form"
              onSubmit={(e) => {
                e.preventDefault();
                void handlePickupLookup();
              }}
              className="flex items-center rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 overflow-hidden"
            >
              <input
                type="text"
                inputMode="numeric"
                maxLength={7}
                data-testid="drop-pickup-input"
                aria-label="输入 6 位取件码快速提取"
                value={pickupInput}
                onChange={(e) => setPickupInput(e.target.value.replace(/[^\d\s]/g, '').slice(0, 7))}
                placeholder="6位取件码"
                className="w-24 sm:w-28 px-2.5 py-1.5 text-xs font-mono tabular-nums bg-transparent text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none"
              />
              <button
                type="submit"
                data-testid="drop-pickup-submit"
                disabled={resolvingPickup}
                aria-label="按取件码提取"
                title="按 6 位取件码打开"
                className="px-2 py-1.5 text-slate-600 dark:text-slate-300 hover:bg-slate-200/70 dark:hover:bg-slate-800 disabled:opacity-50 transition-colors"
              >
                {resolvingPickup ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <ArrowRight className="w-3.5 h-3.5" />
                )}
              </button>
            </form>

            <span className="hidden md:inline text-[11px] font-mono text-slate-400 dark:text-slate-500 whitespace-nowrap">
              {shortcutLabel} 进出
            </span>
            <button
              type="button"
              onClick={() => void fetchSummary()}
              aria-label="刷新投递列表"
              title="刷新列表"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              data-testid="drop-box-close-btn"
              onClick={onClose}
              aria-label="关闭投递盒子"
              className="p-2 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        {!user && summary && summary.guest_enabled === false ? (
          <div className="flex-1 flex flex-col items-center justify-center p-10 text-center space-y-4">
            <FolderOpen className="w-10 h-10 text-slate-400" />
            <div className="space-y-1 max-w-sm">
              <p className="text-base font-semibold text-slate-900 dark:text-white">
                管理员已关闭匿名访客投递
              </p>
              <p className="text-sm text-slate-500 dark:text-slate-400">
                请登录账号后使用个人专属远程投递，或在右上角输入 6 位取件码提取他人分享的内容。
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenAuth();
              }}
              className="px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white whitespace-nowrap"
            >
              立即登录
            </button>
          </div>
        ) : (
          <div className="flex-1 min-h-0 grid grid-cols-1 lg:grid-cols-[minmax(0,1.05fr)_minmax(0,1fr)] divide-y lg:divide-y-0 lg:divide-x divide-slate-200 dark:divide-slate-800 overflow-y-auto lg:overflow-hidden">
            {/* LEFT: Ultra-Clean Composer */}
            <div className="p-5 flex flex-col gap-4 lg:overflow-y-auto">
              {/* Segmented Switch + Quick-Paste Toggle + Target Mount */}
              <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex items-center p-1 rounded-lg bg-slate-100 dark:bg-slate-800/90 shrink-0">
                    <button
                      type="button"
                      data-testid="drop-mode-text"
                      onClick={() => setMode('text')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                        mode === 'text'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <FileText className="w-3.5 h-3.5" />
                      文字投递
                    </button>
                    <button
                      type="button"
                      data-testid="drop-mode-file"
                      onClick={() => setMode('file')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                        mode === 'file'
                          ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                          : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <Upload className="w-3.5 h-3.5" />
                      文件投递
                    </button>
                  </div>

                  <button
                    type="button"
                    data-testid="drop-quick-paste-toggle"
                    aria-pressed={quickPasteAutoSend}
                    onClick={toggleQuickPasteAutoSend}
                    title="开启后，弹窗内任意位置 Ctrl+V 粘贴文字或截图将自动投递并复制链接"
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap ${
                      quickPasteAutoSend
                        ? 'border-blue-500 bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                    }`}
                  >
                    <Zap className="w-3.5 h-3.5" />
                    粘贴即投
                  </button>
                </div>

                {summary && summary.mounts.length > 1 && (
                  <select
                    data-testid="drop-mount-select"
                    aria-label="选择存储挂载点"
                    value={selectedMountId}
                    onChange={(e) => setSelectedMountId(Number(e.target.value))}
                    className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 min-w-0 max-w-full sm:max-w-[200px]"
                  >
                    {summary.mounts.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name} ({m.mount_path})
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {/* Text Delivery Zone: Clean, zero complex toolbar, preserves pasted formatting */}
              {mode === 'text' ? (
                <div className="space-y-2">
                  <div className="relative">
                    <div
                      ref={pasteBoxRef}
                      data-testid="drop-text-input"
                      role="textbox"
                      aria-multiline="true"
                      aria-label="粘贴或输入文字内容"
                      contentEditable
                      suppressContentEditableWarning
                      onPaste={handlePasteInTextBox}
                      onInput={handleInputTextBox}
                      onKeyDown={(e) => {
                        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                          e.preventDefault();
                          void handleSubmitText();
                        }
                      }}
                      className="min-h-[180px] max-h-[280px] overflow-y-auto w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950/70 px-3.5 py-3 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500 whitespace-pre-wrap break-words leading-relaxed"
                    />
                    {!plainText.trim() && !richHtml.trim() && (
                      <div className="pointer-events-none absolute top-3 left-3.5 right-3.5 text-sm text-slate-400 dark:text-slate-500 leading-relaxed">
                        任意位置按 Ctrl+V 直接粘贴文字、代码或富文本（自动保留排版格式）；粘贴截图自动切至文件投递…
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      {quickPasteAutoSend
                        ? '已开启「粘贴即投」：Ctrl+V 将立即投递并复制链接'
                        : preserveRich
                          ? '已保留原始格式（表格/粗体/代码块）· Ctrl+Enter 投递'
                          : '弹窗内任意位置 Ctrl+V 快投 · Ctrl+Enter 立即投递'}
                    </span>
                    <div className="flex items-center gap-3">
                      {preserveRich && (
                        <button
                          type="button"
                          onClick={handleConvertToPlain}
                          className="text-blue-600 dark:text-blue-400 hover:underline whitespace-nowrap"
                        >
                          转为纯文本
                        </button>
                      )}
                      {(plainText || richHtml) && (
                        <button
                          type="button"
                          onClick={resetComposer}
                          className="hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                        >
                          清空
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                /* File Delivery Zone */
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragActive(true);
                  }}
                  onDragLeave={() => setDragActive(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragActive(false);
                    const f = e.dataTransfer.files?.[0];
                    if (f) setSelectedFile(f);
                  }}
                  className={`rounded-xl border-2 border-dashed p-6 text-center transition-colors ${
                    dragActive
                      ? 'border-blue-500 bg-blue-50/50 dark:bg-blue-950/20'
                      : 'border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-950/50'
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    data-testid="drop-file-input"
                    type="file"
                    aria-label="选择上传文件"
                    className="sr-only"
                    onChange={(e) => {
                      const f = e.target.files?.[0] || null;
                      setSelectedFile(f);
                    }}
                  />
                  {uploadProgress ? (
                    <div data-testid="drop-upload-progress" className="space-y-3 py-1 text-left">
                      <div className="flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-slate-800 dark:text-slate-200 truncate">
                          {uploadProgress.channelLabel}
                        </span>
                        <span className="font-mono tabular-nums text-blue-600 dark:text-blue-400 shrink-0">
                          分片 {uploadProgress.uploadedChunks}/{uploadProgress.totalChunks} · {uploadProgress.percent}%
                        </span>
                      </div>
                      <div className="w-full h-2 rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden">
                        <div
                          className="h-full bg-blue-600 transition-all duration-150"
                          style={{ width: `${Math.min(100, Math.max(4, uploadProgress.percent))}%` }}
                        />
                      </div>
                      <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                        <span className="truncate">{selectedFile?.name}</span>
                        <button
                          type="button"
                          onClick={handleCancelUpload}
                          className="text-red-600 dark:text-red-400 hover:underline shrink-0 ml-2"
                        >
                          取消上传
                        </button>
                      </div>
                    </div>
                  ) : selectedFile ? (
                    <div className="space-y-2">
                      <Paperclip className="w-7 h-7 mx-auto text-blue-600 dark:text-blue-400" />
                      <p className="text-sm font-semibold text-slate-900 dark:text-white break-all">
                        {selectedFile.name}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                        {formatDropBytes(selectedFile.size)} · 存至 {summary?.user_dir || (user ? `/drop/${user.username}` : '/drop/_guest')}
                      </p>
                      <div className="flex items-center justify-center gap-3 pt-1">
                        <button
                          type="button"
                          onClick={() => fileInputRef.current?.click()}
                          className="text-xs font-medium text-blue-600 dark:text-blue-400 hover:underline"
                        >
                          更换文件
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedFile(null);
                            if (fileInputRef.current) fileInputRef.current.value = '';
                          }}
                          className="text-xs font-medium text-slate-500 hover:text-slate-900 dark:hover:text-white"
                        >
                          移除
                        </button>
                      </div>
                    </div>
                  ) : !user && summary?.allow_file_upload === false ? (
                    <div className="space-y-2.5 py-2">
                      <Upload className="w-7 h-7 mx-auto text-slate-400" />
                      <p className="text-sm font-medium text-slate-700 dark:text-slate-200">
                        当前匿名访客仅开放文字投递
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        登录账号即可上传文件并获得专属隔离目录与更大空间配额。
                      </p>
                      <button
                        type="button"
                        onClick={() => {
                          onClose();
                          onOpenAuth();
                        }}
                        className="px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-700 text-white"
                      >
                        登录上传文件
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-2.5">
                      <Upload className="w-7 h-7 mx-auto text-slate-400" />
                      <div>
                        <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                          拖拽文件、Ctrl+V 粘贴截图，或点击选择文件
                        </p>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                          存入隔离目录 <span className="font-mono">{summary?.user_dir}</span> · {sizeLimitLabel} · 大文件自动分片续传
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="px-3.5 py-1.5 rounded-lg text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
                      >
                        选择本地文件
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Compact 1-row Share, Burn & Expiry Controls */}
              <div className="flex flex-wrap items-center gap-3 pt-1">
                <label
                  title={!user ? '访客投递默认公开共享，可设置访问密码或阅后即焚' : undefined}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none"
                >
                  <input
                    type="checkbox"
                    data-testid="drop-public-toggle"
                    checked={!user ? true : isPublic}
                    disabled={!user || (summary ? !summary.limits.allow_public_share : false)}
                    onChange={(e) => setIsPublic(e.target.checked)}
                    className="rounded border-slate-300 text-blue-600"
                  />
                  公开共享
                </label>

                <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    data-testid="drop-burn-toggle"
                    checked={burnAfterRead}
                    onChange={(e) => setBurnAfterRead(e.target.checked)}
                    className="rounded border-slate-300 text-rose-600"
                  />
                  <Flame className={`w-3.5 h-3.5 ${burnAfterRead ? 'text-rose-600 dark:text-rose-400' : 'text-slate-400'}`} />
                  <span className={burnAfterRead ? 'text-rose-600 dark:text-rose-400' : ''}>阅后即焚</span>
                </label>

                {isPublic && (
                  <div className="relative flex-1 min-w-[125px] max-w-[170px]">
                    <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      data-testid="drop-password-input"
                      aria-label="访问密码（可选）"
                      value={accessPassword}
                      onChange={(e) => setAccessPassword(e.target.value)}
                      placeholder="访问密码（可选）"
                      className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 focus:outline-none focus:border-blue-500"
                    />
                  </div>
                )}

                <select
                  aria-label="文件保留时长"
                  value={retentionHours}
                  onChange={(e) => setRetentionHours(Number(e.target.value))}
                  className="text-xs px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-700 dark:text-slate-200 tabular-nums"
                >
                  {retentionOptions.map((opt) => (
                    <option key={opt.hours} value={opt.hours}>
                      保留 {opt.label}
                    </option>
                  ))}
                </select>

                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white ml-auto whitespace-nowrap"
                >
                  更多
                  {showAdvanced ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                </button>
              </div>

              {/* Optional Collapsed Advanced Fields */}
              {showAdvanced && (
                <div className={`grid grid-cols-1 ${user ? 'sm:grid-cols-3' : 'sm:grid-cols-2'} gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800`}>
                  <input
                    type="text"
                    aria-label="自定义标题"
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    placeholder="标题（默认自动提取）"
                    className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                  />
                  {user && (
                    <input
                      type="text"
                      aria-label="自定义短码"
                      value={customCode}
                      onChange={(e) => setCustomCode(e.target.value)}
                      placeholder="自定义短码（可选）"
                      className="px-2.5 py-1.5 text-xs font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                    />
                  )}
                  <input
                    type="number"
                    min={0}
                    max={999}
                    disabled={burnAfterRead}
                    aria-label="最大下载或查看次数"
                    value={burnAfterRead ? 1 : maxDownloads || ''}
                    onChange={(e) => setMaxDownloads(Math.max(0, Number(e.target.value) || 0))}
                    placeholder={burnAfterRead ? '阅后即焚固定为 1 次' : '最大提取次数 (0=不限)'}
                    className="px-2.5 py-1.5 text-xs font-mono tabular-nums rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 disabled:opacity-60"
                  />
                </div>
              )}

              {/* Primary Action */}
              <div className="flex items-center justify-end pt-1">
                <button
                  type="button"
                  data-testid="drop-submit-btn"
                  disabled={submitting || (mode === 'file' && !user && summary?.allow_file_upload === false)}
                  onClick={() => void (mode === 'text' ? handleSubmitText() : handleSubmitFile())}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white disabled:opacity-60 transition-colors whitespace-nowrap w-full sm:w-auto"
                >
                  {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                  {mode === 'text' ? '立即投递文字' : '上传并生成链接'}
                </button>
              </div>

              {/* Instant Share Link + Pickup Code + QR Banner after Delivery */}
              {lastCreated && (
                <div
                  data-testid="drop-last-created"
                  className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 space-y-2.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                          已投递：{lastCreated.title}
                        </p>
                        {lastCreated.burn_after_read && (
                          <span className="inline-flex items-center gap-0.5 text-[11px] font-medium text-rose-600 dark:text-rose-400 shrink-0">
                            <Flame className="w-3 h-3" />
                            阅后即焚
                          </span>
                        )}
                      </div>
                      <p className="text-xs font-mono text-blue-600 dark:text-blue-400 truncate mt-0.5">
                        {buildDropShareUrl(lastCreated.share_code)}
                      </p>
                    </div>
                    {lastCreated.pickup_code && (
                      <div className="text-right shrink-0 pl-2 border-l border-slate-200 dark:border-slate-800">
                        <p className="text-[10px] text-slate-500 dark:text-slate-400">取件码</p>
                        <p
                          data-testid="drop-latest-pickup-code"
                          className="text-sm font-bold font-mono tracking-wider text-slate-900 dark:text-white tabular-nums"
                        >
                          {formatPickupCodeDisplay(lastCreated.pickup_code)}
                        </p>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      data-testid="drop-latest-qr-btn"
                      onClick={() => setQrItem(lastCreated)}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      <QrCode className="w-3.5 h-3.5" />
                      扫码互传
                    </button>
                    <button
                      type="button"
                      data-testid="drop-copy-latest-btn"
                      onClick={() => void handleCopyShareLink(lastCreated, 'latest')}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:opacity-90 whitespace-nowrap"
                    >
                      {copiedId === 'latest' ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                      复制链接
                    </button>
                    <button
                      type="button"
                      data-testid="drop-open-latest-share-btn"
                      onClick={() => {
                        onClose();
                        onOpenSharePage(lastCreated.share_code);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      打开分享页
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* RIGHT: My Exclusive Directory & Delivery History */}
            <div className="p-5 flex flex-col min-h-0 lg:overflow-hidden">
              {previewItem ? (
                /* Clean Read-Only Preview (with hidden light edit toggle) */
                <div className="flex flex-col flex-1 min-h-0 space-y-3">
                  <div className="flex items-center justify-between gap-2 pb-2 border-b border-slate-100 dark:border-slate-800">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold text-slate-900 dark:text-white truncate">
                        {previewItem.title}
                      </h3>
                      <p className="text-xs text-slate-500 dark:text-slate-400 font-mono truncate">
                        {previewItem.virtual_path}
                        {previewItem.pickup_code ? ` · 取件码 ${previewItem.pickup_code}` : ''}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setPreviewItem(null);
                        setShowInlineEdit(false);
                      }}
                      className="text-xs text-slate-500 hover:text-slate-900 dark:hover:text-white whitespace-nowrap"
                    >
                      返回列表
                    </button>
                  </div>

                  {showInlineEdit ? (
                    <div className="flex-1 flex flex-col gap-2.5 min-h-0">
                      <input
                        type="text"
                        aria-label="修改标题"
                        value={editTitleDraft}
                        onChange={(e) => setEditTitleDraft(e.target.value)}
                        className="px-3 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100"
                      />
                      <textarea
                        aria-label="修改文字内容"
                        value={editTextDraft}
                        onChange={(e) => setEditTextDraft(e.target.value)}
                        className="flex-1 min-h-[200px] p-3 text-sm font-mono rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100 resize-none"
                      />
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setShowInlineEdit(false)}
                          className="px-3 py-1.5 text-xs rounded-lg text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                        >
                          取消
                        </button>
                        <button
                          type="button"
                          disabled={savingInlineEdit}
                          onClick={() => void handleSaveInlineTextEdit()}
                          className="px-3.5 py-1.5 text-xs font-semibold rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-60"
                        >
                          保存修改
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="flex-1 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 p-4 text-sm text-slate-800 dark:text-slate-100">
                        {previewItem.text_format === 'rich_html' && previewItem.html_content ? (
                          <div
                            className="drop-rich-content space-y-2 leading-relaxed break-words [&_pre]:p-3 [&_pre]:rounded-lg [&_pre]:bg-slate-900 [&_pre]:text-slate-100 [&_pre]:overflow-x-auto [&_code]:font-mono [&_code]:text-xs [&_ul]:list-disc [&_ul]:pl-5 [&_ol]:list-decimal [&_ol]:pl-5 [&_h1]:text-lg [&_h1]:font-bold [&_h2]:text-base [&_h2]:font-bold [&_h3]:text-sm [&_h3]:font-semibold [&_table]:w-full [&_table]:border-collapse [&_td]:border [&_td]:border-slate-300 [&_td]:dark:border-slate-700 [&_td]:px-2 [&_td]:py-1 [&_th]:border [&_th]:border-slate-300 [&_th]:dark:border-slate-700 [&_th]:px-2 [&_th]:py-1 [&_a]:text-blue-600 [&_a]:underline"
                            dangerouslySetInnerHTML={{ __html: previewItem.html_content }}
                          />
                        ) : (
                          <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-relaxed">
                            {previewItem.text_content || ''}
                          </pre>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() => {
                            setEditTitleDraft(previewItem.title);
                            setEditTextDraft(previewItem.text_content || '');
                            setShowInlineEdit(true);
                          }}
                          className="text-xs text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white whitespace-nowrap"
                        >
                          轻量微调
                        </button>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setQrItem(previewItem)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                          >
                            <QrCode className="w-3.5 h-3.5" />
                            二维码
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              const ok =
                                previewItem.text_format === 'rich_html' && previewItem.html_content
                                  ? await copyRichHtmlToClipboard(
                                      previewItem.html_content,
                                      previewItem.text_content || '',
                                    )
                                  : await copyTextToClipboard(previewItem.text_content || '');
                              if (ok) toast.success('已复制内容（保留格式）');
                            }}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 whitespace-nowrap"
                          >
                            <Copy className="w-3.5 h-3.5" />
                            复制内容
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopyShareLink(previewItem, previewItem.id)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                            复制链接
                          </button>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              ) : (
                <>
                  {/* Filter Bar */}
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800 shrink-0">
                    <span className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      {user ? '我的专属投递记录' : '本机临时投递记录'}
                    </span>
                    <div className="inline-flex items-center p-0.5 rounded-lg bg-slate-100 dark:bg-slate-800">
                      {(
                        [
                          { id: 'all', label: '全部' },
                          { id: 'file', label: '文件' },
                          { id: 'text', label: '文字' },
                        ] as const
                      ).map((tab) => (
                        <button
                          key={tab.id}
                          type="button"
                          onClick={() => setListFilter(tab.id)}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap ${
                            listFilter === tab.id
                              ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-xs'
                              : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                          }`}
                        >
                          {tab.label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Items List */}
                  <div className="flex-1 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800/90 mt-1">
                    {loading && !summary ? (
                      <div className="py-12 text-center text-xs text-slate-400 flex items-center justify-center gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        正在加载专属投递目录…
                      </div>
                    ) : filteredItems.length === 0 ? (
                      <div className="py-14 text-center space-y-1.5">
                        <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
                          暂无投递内容
                        </p>
                        <p className="text-xs text-slate-400 dark:text-slate-500">
                          在左侧直接粘贴文字或拖入文件，即可同步至专属目录并生成取件码与分享链接
                        </p>
                      </div>
                    ) : (
                      filteredItems.map((item) => {
                        const rem = formatRemainingTime(item.expires_at);
                        const isEditingShare = settingsItemId === item.id;
                        return (
                          <div key={item.id} className="py-3 space-y-2">
                            <div className="flex items-start justify-between gap-2.5">
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center gap-2">
                                  {item.kind === 'file' ? (
                                    <Paperclip className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400 shrink-0" />
                                  ) : (
                                    <FileText className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400 shrink-0" />
                                  )}
                                  <button
                                    type="button"
                                    onClick={() => {
                                      if (item.kind === 'text') {
                                        setPreviewItem(item);
                                        setShowInlineEdit(false);
                                      } else {
                                        onClose();
                                        onOpenSharePage(item.share_code);
                                      }
                                    }}
                                    className="text-sm font-medium text-slate-900 dark:text-white hover:text-blue-600 dark:hover:text-blue-400 truncate text-left"
                                  >
                                    {item.title}
                                  </button>
                                </div>
                                <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                                  <span>{formatDropBytes(item.size_bytes)}</span>
                                  <span aria-hidden="true">·</span>
                                  <span className="inline-flex items-center gap-0.5">
                                    {item.is_public ? (
                                      <>
                                        <Globe className="w-3 h-3" />
                                        {item.has_password ? '密码分享' : '公开'}
                                      </>
                                    ) : (
                                      <>
                                        <Lock className="w-3 h-3" />
                                        仅本人
                                      </>
                                    )}
                                  </span>
                                  {item.burn_after_read && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="inline-flex items-center gap-0.5 text-rose-600 dark:text-rose-400 font-medium">
                                        <Flame className="w-3 h-3" />
                                        阅后即焚
                                      </span>
                                    </>
                                  )}
                                  {item.pickup_code && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span className="font-mono text-slate-600 dark:text-slate-300">
                                        码 {item.pickup_code}
                                      </span>
                                    </>
                                  )}
                                  <span aria-hidden="true">·</span>
                                  <span className={rem.expired ? 'text-amber-600 dark:text-amber-400' : ''}>
                                    {rem.label}
                                  </span>
                                  {item.kind === 'text' && item.text_format === 'rich_html' && (
                                    <>
                                      <span aria-hidden="true">·</span>
                                      <span>保留格式</span>
                                    </>
                                  )}
                                </div>
                                <p className="text-[11px] font-mono text-slate-400 dark:text-slate-500 truncate mt-0.5">
                                  {item.virtual_path}
                                </p>
                              </div>

                              {/* Clean single-line row actions */}
                              <div className="flex items-center gap-0.5 shrink-0">
                                {item.kind === 'text' ? (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPreviewItem(item);
                                      setShowInlineEdit(false);
                                    }}
                                    aria-label={`查看 ${item.title}`}
                                    title="查看保留格式内容"
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    <Eye className="w-3.5 h-3.5" />
                                  </button>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handleOwnerDownload(item)}
                                    aria-label={`下载 ${item.original_filename}`}
                                    title="直接下载文件"
                                    className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
                                  >
                                    <Download className="w-3.5 h-3.5" />
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => setQrItem(item)}
                                  aria-label={`扫码或查看 ${item.title} 取件码`}
                                  title="扫码互传 / 6位取件码"
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <QrCode className="w-3.5 h-3.5" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => void handleCopyShareLink(item, item.id)}
                                  aria-label={`复制 ${item.title} 分享链接`}
                                  title="复制共享链接"
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-blue-600 dark:text-slate-400 dark:hover:text-blue-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  {copiedId === item.id ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    onClose();
                                    onOpenSharePage(item.share_code);
                                  }}
                                  aria-label={`打开 ${item.title} 分享页`}
                                  title="打开分享访问页"
                                  className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => openItemSettings(item)}
                                  aria-label={`设置 ${item.title} 分享权限`}
                                  title="公开、密码与即焚设置"
                                  className={`p-1.5 rounded-lg transition-colors ${
                                    isEditingShare
                                      ? 'bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400'
                                      : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800'
                                  }`}
                                >
                                  <SlidersHorizontal className="w-3.5 h-3.5" />
                                </button>

                                <button
                                  type="button"
                                  disabled={deletingId === item.id}
                                  onClick={() => void handleDeleteItem(item)}
                                  aria-label={`删除 ${item.title}`}
                                  title="从专属目录删除"
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>

                            {/* Inline Share/Password/Burn Quick Settings */}
                            {isEditingShare && (
                              <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-2 text-xs">
                                {user && (
                                  <label className="inline-flex items-center gap-1.5 text-slate-700 dark:text-slate-300 cursor-pointer">
                                    <input
                                      type="checkbox"
                                      checked={settingsPublic}
                                      onChange={(e) => setSettingsPublic(e.target.checked)}
                                      className="rounded border-slate-300 text-blue-600"
                                    />
                                    公开分享
                                  </label>
                                )}
                                <label className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={settingsBurn}
                                    onChange={(e) => setSettingsBurn(e.target.checked)}
                                    className="rounded border-slate-300 text-rose-600"
                                  />
                                  阅后即焚
                                </label>
                                {settingsPublic && (
                                  <input
                                    type="text"
                                    value={settingsPassword}
                                    onChange={(e) => setSettingsPassword(e.target.value)}
                                    placeholder={item.has_password ? '输入新密码覆盖' : '设置访问密码'}
                                    className="flex-1 min-w-[120px] px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-900 dark:text-slate-100"
                                  />
                                )}
                                <div className="flex items-center gap-1.5 ml-auto">
                                  {item.has_password && (
                                    <button
                                      type="button"
                                      disabled={savingItemSettings}
                                      onClick={() => void handleSaveItemSettings(item, true)}
                                      className="px-2 py-1 rounded text-amber-700 dark:text-amber-400 hover:bg-amber-50 dark:hover:bg-amber-950/40 whitespace-nowrap"
                                    >
                                      清除密码
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={savingItemSettings}
                                    onClick={() => void handleSaveItemSettings(item, false)}
                                    className="px-2.5 py-1 rounded bg-blue-600 text-white font-medium hover:bg-blue-700 disabled:opacity-60 whitespace-nowrap"
                                  >
                                    保存
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        )}
      </div>

      <DropQrPopover
        open={Boolean(qrItem)}
        title={qrItem?.title || ''}
        shareCode={qrItem?.share_code || ''}
        pickupCode={qrItem?.pickup_code || ''}
        hasPassword={qrItem?.has_password}
        burnAfterRead={qrItem?.burn_after_read}
        onClose={() => setQrItem(null)}
        onOpenShare={(code) => {
          onClose();
          onOpenSharePage(code);
        }}
      />
    </div>
  );
};
