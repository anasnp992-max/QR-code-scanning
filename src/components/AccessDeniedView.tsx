import { Lock, ArrowLeft, ShieldAlert } from 'lucide-react';
import type { EffectiveRbacSession, RbacAction, RbacModuleKey } from '../lib/rbacCatalog.ts';
import { RBAC_MODULES } from '../lib/rbacCatalog.ts';

interface AccessDeniedViewProps {
  session: EffectiveRbacSession | null;
  moduleKey?: RbacModuleKey;
  action?: RbacAction;
  onGoSafeHome: () => void;
}

export function AccessDeniedView({
  session,
  moduleKey,
  action = 'view',
  onGoSafeHome,
}: AccessDeniedViewProps) {
  const modLabel = RBAC_MODULES.find((m) => m.key === moduleKey)?.label || moduleKey || 'this module';
  const deactivated = session && !session.user.active;

  return (
    <div className="min-h-[60vh] flex items-center justify-center p-4">
      <div className="max-w-md w-full bg-white border border-slate-200 rounded-2xl p-8 text-center shadow-sm space-y-5">
        <div className="w-14 h-14 mx-auto rounded-2xl bg-rose-50 border border-rose-200 flex items-center justify-center">
          {deactivated ? (
            <ShieldAlert className="w-7 h-7 text-rose-600" />
          ) : (
            <Lock className="w-7 h-7 text-rose-600" />
          )}
        </div>

        <div className="space-y-1.5">
          <h1 className="text-xl font-bold text-slate-900">
            {deactivated ? 'Account Deactivated' : 'Access Denied'}
          </h1>
          <p className="text-sm text-slate-600">
            {deactivated
              ? 'Your account has been deactivated by an administrator. Contact your Admin to restore access.'
              : `You do not have permission to ${action} ${modLabel}. Both menu visibility and direct URL access are restricted by your role permissions.`}
          </p>
        </div>

        {session && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-3.5 text-left text-xs space-y-1.5">
            <div className="flex justify-between">
              <span className="text-slate-500">Signed in user</span>
              <span className="font-semibold text-slate-900">{session.user.name}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Assigned role</span>
              <span className="font-semibold text-violet-700">
                {session.roles.map((r) => r.name).join(', ') || 'None'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Required permission</span>
              <span className="font-mono text-rose-700">
                {moduleKey ? `${moduleKey}:${action}` : 'authorized:access'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-500">Account status</span>
              <span className={`font-semibold ${session.user.active ? 'text-emerald-700' : 'text-rose-700'}`}>
                {session.user.active ? 'Active' : 'Inactive'}
              </span>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={onGoSafeHome}
          className="inline-flex items-center justify-center gap-2 w-full py-2.5 px-4 text-sm font-semibold rounded-xl bg-violet-600 text-white hover:bg-violet-700 transition-colors"
        >
          <ArrowLeft className="w-4 h-4" />
          Return to Authorized Workspace
        </button>
      </div>
    </div>
  );
}
