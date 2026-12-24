import { useCallback } from 'react';
import { useAuth } from '../../context/AuthContext';

// أنواع ومساعدات مشتركة لصفحة «محاكاة الزيارة» — server/modules/roleplay
const API = import.meta.env.VITE_API_URL || '';

export interface RpItem {
  id: number; name: string; scientificName: string | null; dosage: string | null; form: string | null; company: string | null;
  ready: boolean; cardAt: string | null; cardBy: string | null;
}
export interface Persona { id: string; label: string; emoji: string; hint: string }
export interface Difficulty { id: string; label: string; minutes: number }
export interface Axis { id: string; label: string; weight: number }
export interface MyExam {
  id: number; itemName: string; specialty: string; difficulty: string; passScore: number; note: string | null; dueAt: string | null; by: string;
  state: 'open' | 'done' | 'expired'; sessionId: number | null; score: number | null;
}
export interface Boot {
  isManager: boolean; items: RpItem[]; personas: Persona[]; difficulties: Difficulty[]; specialties: string[]; axes: Axis[];
  limit: { used: number; max: number }; myExams: MyExam[];
}
export interface Card {
  manufacturer: string;
  composition: string; indications: string; posology: string; contraindications: string; sideEffects: string; notes: string;
  keyMessages: string[]; strengths: string[]; competitors: { name: string; diff: string }[]; objections: { q: string; a: string }[];
}
export interface Started {
  id: number; channel: 'voice' | 'text'; doctorName: string; itemName: string; specialty: string; persona: string | null; gender: string;
  difficulty: string; exam: boolean; maxMinutes: number; targetMinutes: number; hints: string[] | null;
  live: { token: string; model: string } | null; first: string | null;
}
export interface SessionRow {
  id: number; userId: number; examId: number | null; itemName: string; specialty: string; persona: string; difficulty: string;
  channel: string; status: string; outcome: string | null; durationSec: number; score: number | null; createdAt: string;
}
export interface Evaluation {
  scores: Record<string, number | null>; comments: Record<string, string>; summary: string;
  messages: { text: string; said: boolean }[]; strengths: string[]; improvements: string[];
  mistakes: { quote: string; correct: string }[]; missed: { question: string; better: string }[]; unverified: string[];
}
export interface SessionFull extends SessionRow {
  gender: string; doctorName: string; transcript: { role: 'rep' | 'doctor'; text: string }[] | null;
  evaluation: Evaluation | null; hasAudio: boolean; mine: boolean; userName: string;
}

export type Call = <T>(path: string, init?: { method?: string; json?: unknown; form?: FormData }) => Promise<T>;

/** نداء موحّد لـ/api/roleplay — يرمي Error برسالة عربية جاهزة للعرض. */
export function useRoleplayApi(): { call: Call; blob: (path: string) => Promise<Blob> } {
  const { token } = useAuth();
  const call = useCallback<Call>(async (path, init = {}) => {
    let res: Response;
    try {
      res = await fetch(`${API}/api/roleplay${path}`, {
        method: init.method ?? (init.json !== undefined || init.form ? 'POST' : 'GET'),
        headers: { Authorization: `Bearer ${token}`, ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}) },
        body: init.form ?? (init.json !== undefined ? JSON.stringify(init.json) : undefined),
      });
    } catch { throw new Error('لا يوجد اتصال بالإنترنت. حاول مرة ثانية.'); }
    const j = await res.json().catch(() => null);
    if (!res.ok || !j?.success) throw new Error(j?.message || j?.error || 'تعذّر تنفيذ الطلب. حاول مرة ثانية.');
    return j.data;
  }, [token]);
  const blob = useCallback(async (path: string) => {
    const res = await fetch(`${API}/api/roleplay${path}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error('تعذّر تحميل التسجيل.');
    return res.blob();
  }, [token]);
  return { call, blob };
}

export const OUTCOME_LABEL: Record<string, string> = {
  convinced: 'اقتنع وسيكتب الايتم', trial: 'سيجرّبه على مريض أو اثنين', not_convinced: 'لم يقتنع',
};
export const fmtDate = (iso: string) => new Date(iso).toLocaleDateString('ar-IQ-u-nu-latn', { day: 'numeric', month: 'short', year: 'numeric' });
export const fmtTime = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
export const scoreTone = (n: number | null) => (n === null ? 'none' : n >= 75 ? 'good' : n >= 55 ? 'mid' : 'low');

export function ScoreBadge({ value }: { value: number | null }) {
  return <span className={`rp-score rp-score--${scoreTone(value)}`}>{value ?? '—'}</span>;
}
export function ErrorNote({ text }: { text: string }) {
  return text ? <div className="rp-error" role="alert">{text}</div> : null;
}
