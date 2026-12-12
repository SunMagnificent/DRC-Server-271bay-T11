const crypto = require('crypto');
const { pool } = require('../db');
const wallet = require('../lib/ddz-wallet');
const { requireAdminSession } = require('../lib/mdm-helpers');
const { loadQuestions, saveQuestions } = require('../lib/playground-store');

module.exports = function registerAdminPlayground(app) {
    app.get('/admin/playground/doudizhu-qb', requireAdminSession, async (req, res) => {
        const lookup=String(req.query.username||'').trim().slice(0,80);
        let account=null, ledger=[], error='';
        try {
            if (lookup) {
                const [[u]]=await pool.query('SELECT u.id,u.username,COALESCE(w.balance,3000) AS balance FROM users u LEFT JOIN ddz_wallet w ON w.uid=u.id WHERE u.username=?',[lookup]);
                if(u){account=u;[ledger]=await pool.query('SELECT delta,balance,actor,reason,created FROM ddz_ledger WHERE uid=? ORDER BY id DESC LIMIT 30',[u.id]);}
                else error='没有找到该用户名';
            }
        } catch (e) { console.error('ddz admin:',e.message);error='暂时无法查询 QB'; }
        req.session.ddzCsrf ||= crypto.randomBytes(24).toString('hex');
        res.set('Cache-Control','no-store').render('admin/doudizhu-qb',{username:req.session.adminUsername,lookup,account,ledger,error,csrf:req.session.ddzCsrf});
    });
    app.post('/admin/playground/doudizhu-qb', requireAdminSession, async (req,res)=>{
        if(!req.session.ddzCsrf||req.body?.csrf!==req.session.ddzCsrf)return res.status(403).json({success:false,message:'会话已过期，请刷新页面'});
        const {lookup,mode,amount,reason}=req.body;
        if(typeof lookup!=='string'||!lookup||lookup.length>80||!['add','subtract','set'].includes(mode)||!Number.isInteger(amount)||amount<0||amount>1e9||typeof reason!=='string'||!reason.trim()||reason.length>255)return res.status(400).json({success:false,message:'请填写有效数值和原因'});
        try{const balance=await wallet.adjust(lookup,mode,amount,req.session.adminUsername,reason.trim());res.json({success:true,balance});}
        catch(e){if(e.code)console.error('ddz admin:',e.message);res.status(400).json({success:false,message:e.code?'QB 修改失败':e.message});}
    });
    app.get('/admin/playground/questions', requireAdminSession, (req, res) => {
        const questions = loadQuestions();
        res.render('admin/playground-questions', {
            username: req.session.adminUsername,
            questions,
            questionJson: JSON.stringify(questions, null, 2)
        });
    });

    app.post('/admin/playground/questions/import', requireAdminSession, (req, res) => {
        try {
            const payload = JSON.parse(String(req.body.questions || ''));
            const questions = saveQuestions(payload);
            res.json({ success: true, message: `已导入 ${questions.length} 道题目` });
        } catch (error) {
            res.json({ success: false, message: error.message || '题库格式无效' });
        }
    });
};
