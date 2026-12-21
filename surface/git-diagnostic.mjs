// Offline candidate only. No process, network or filesystem operations here.
const allowed=['PATH','Path','SYSTEMROOT','SystemRoot','WINDIR','TEMP','TMP','USERPROFILE','HOMEDRIVE','HOMEPATH','PATHEXT','COMSPEC','PROGRAMDATA','ALLUSERSPROFILE','APPDATA','LOCALAPPDATA','USERNAME','USERDOMAIN','SYSTEMDRIVE','OS'];
export function pickWindowsEnv(source){
 const out={};const seen=new Set();
 for(const name of allowed){const k=Object.keys(source).find(x=>x.toUpperCase()===name.toUpperCase());if(k&&source[k]&&!seen.has(name.toUpperCase())){out[k]=source[k];seen.add(name.toUpperCase());}}
 return out;
}
export function classifyGitFailure(q){
 const s=String(q.stderr??'');
 if(q.error?.code==='ETIMEDOUT')return 'timeout';
 if(q.error?.code==='ENOENT')return 'git_not_found';
 if(q.error)return 'process_error';
 if(q.signal)return 'process_interrupted';
 if(/remote host identification has changed|host key verification failed|no matching host key type|no .*host key is known/i.test(s))return 'host_key_verification';
 if(/permission denied \(publickey\)|authentication failed/i.test(s))return 'authentication_denied';
 if(/repository not found|access denied|not authorized|permission to .* denied/i.test(s))return 'repository_access_denied';
 if(/could not resolve hostname|could not resolve host/i.test(s))return 'dns_failure';
 if(/connection timed out|connection refused|network is unreachable|connection reset/i.test(s))return 'connection_failure';
 if(/unable to create directory|could not create directory|cannot create directory|failed to create directory/i.test(s))return 'directory_failure';
 if(/cannot run ssh|cannot spawn ssh|unable to fork/i.test(s))return 'ssh_process_failure';
 return 'unclassified_git_failure';
}
const sides=new Set(['private','public','signal']);const steps=new Set(['clone','rev-parse','ls-tree','read-tree','add','diff','show','commit','push','ls-remote']);
export function sanitizedFailure(side,verb,q){
 if(!sides.has(side)||!steps.has(verb))throw Error('invalid_diagnostic_label');
 return {side,verb,category:classifyGitFailure(q),exitCode:Number.isInteger(q.status)?q.status:null};
}

