-- 監査ログの更新を禁止する
CREATE TRIGGER IF NOT EXISTS trg_cms_audit_logs_no_update
BEFORE UPDATE ON cms_audit_logs
BEGIN
    SELECT RAISE(ABORT, 'CMS audit logs are immutable');
END;

-- 監査ログの削除を禁止する
CREATE TRIGGER IF NOT EXISTS trg_cms_audit_logs_no_delete
BEFORE DELETE ON cms_audit_logs
BEGIN
    SELECT RAISE(ABORT, 'CMS audit logs are immutable');
END;