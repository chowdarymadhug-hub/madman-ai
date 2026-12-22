import { db } from '../database/connection.js';

export function getAuthUser(userId) {
  if(!userId)return null;
  const row=db.prepare(`SELECT u.id,u.email,u.full_name AS fullName,u.phone,u.status,u.branch_id AS branchId,u.is_owner_admin AS isOwnerAdmin,r.code AS role,r.label AS roleLabel
    FROM users u JOIN user_roles ur ON ur.user_id=u.id JOIN roles r ON r.id=ur.role_id WHERE u.id=? AND u.status='Active'`).get(userId);
  if(!row)return null;
  if(row.role==='trainer'&&!db.prepare('SELECT 1 FROM trainers WHERE user_id=? AND active=1').get(userId))return null;
  row.isOwnerAdmin=Boolean(row.isOwnerAdmin);
  const rolePerms=db.prepare(`SELECT p.code FROM role_permissions rp JOIN permissions p ON p.id=rp.permission_id JOIN user_roles ur ON ur.role_id=rp.role_id WHERE ur.user_id=?`).all(userId).map(x=>x.code);
  const grants=db.prepare(`SELECT p.code,up.branch_id,up.effect FROM user_permissions up JOIN permissions p ON p.id=up.permission_id WHERE up.user_id=?`).all(userId);
  row.permissions=row.role==='admin'?
    grants.filter(x=>x.effect==='allow').map(x=>x.code):
    [...new Set([...rolePerms,...grants.filter(x=>x.effect==='allow').map(x=>x.code)])];
  row.permissionScopes=grants.filter(x=>x.effect==='allow').map(x=>({permission:x.code,branchId:x.branch_id}));
  return row;
}

export function can(user, permission, branchId) {
  if(!user)return false;
  if(user.isOwnerAdmin)return true;
  const grants=db.prepare(`SELECT up.branch_id,up.effect FROM user_permissions up JOIN permissions p ON p.id=up.permission_id WHERE up.user_id=? AND p.code=?`).all(user.id,permission);
  if(user.role==='admin') {
    const scoped=branchId==null?grants.filter(x=>x.branch_id==='*'):grants.filter(x=>x.branch_id==='*'||x.branch_id===branchId);
    if(scoped.some(x=>x.effect==='deny'))return false;
    return scoped.some(x=>x.effect==='allow');
  }
  if(grants.some(x=>x.effect==='deny'&&(x.branch_id==='*'||x.branch_id===branchId)))return false;
  return grants.some(x=>x.effect==='allow'&&(x.branch_id==='*'||x.branch_id===branchId)) || Boolean(db.prepare(`SELECT 1 FROM user_roles ur JOIN role_permissions rp ON rp.role_id=ur.role_id JOIN permissions p ON p.id=rp.permission_id WHERE ur.user_id=? AND p.code=?`).get(user.id,permission));
}

export function canAny(user, permission) {
  if(!user)return false;
  if(user.isOwnerAdmin)return true;
  if(user.role!=='admin')return can(user,permission,null);
  const rows=db.prepare(`SELECT up.branch_id,up.effect FROM user_permissions up JOIN permissions p ON p.id=up.permission_id WHERE up.user_id=? AND p.code=?`).all(user.id,permission);
  if(rows.some(x=>x.effect==='deny'&&x.branch_id==='*'))return false;
  return rows.some(x=>x.effect==='allow');
}

export function requireAuth(req,res,next) {
  const user=getAuthUser(req.session?.userId);
  if(!user){if(req.session)delete req.session.userId;return res.status(401).json({error:{code:'AUTH_REQUIRED',message:'Please sign in to continue.'}})}
  req.user=user; next();
}

export function requireRole(...roles) { return (req,res,next)=>{if(!req.user)return res.status(401).json({error:{code:'AUTH_REQUIRED',message:'Please sign in.'}});if(!roles.includes(req.user.role))return res.status(403).json({error:{code:'FORBIDDEN',message:'You do not have access to this area.'}});next()}; }
export function requirePermission(permission,branchFrom=(req)=>req.params.branchId||req.body?.branchId||null) {
  return (req,res,next)=>{const branchId=branchFrom(req);if(!can(req.user,permission,branchId))return res.status(403).json({error:{code:'FORBIDDEN',message:'You do not have permission for this action.'}});next()};
}

export function userBranchIds(user,permission) {
  if(user.isOwnerAdmin)return null;
  if(user.role!=='admin')return user.branchId?[user.branchId]:[];
  const rows=db.prepare(`SELECT up.branch_id,up.effect FROM user_permissions up JOIN permissions p ON p.id=up.permission_id WHERE up.user_id=? AND p.code=?`).all(user.id,permission);
  if(rows.some(x=>x.effect==='allow'&&x.branch_id==='*')&&!rows.some(x=>x.effect==='deny'&&x.branch_id==='*')){
    const excluded=rows.filter(x=>x.effect==='deny'&&x.branch_id!=='*').map(x=>x.branch_id);
    return db.prepare(`SELECT id FROM branches ${excluded.length?`WHERE id NOT IN (${excluded.map(()=>'?').join(',')})`:''}`).all(...excluded).map(x=>x.id);
  }
  return rows.filter(x=>x.effect==='allow').map(x=>x.branch_id).filter(id=>id!=='*'&&!rows.some(y=>y.effect==='deny'&&y.branch_id===id));
}
