from pathlib import Path
import os, subprocess, hashlib
root=Path('target/loader-r3').resolve()
root.mkdir(parents=True, exist_ok=True)
dll=next((Path(os.environ.get('CARGO_HOME', Path.home() / '.cargo')) / 'registry/src').glob('*/webview2-com-sys-0.39.1/x64/WebView2Loader.dll'))
b=dll.read_bytes()
print(dll,len(b),hashlib.sha256(b).hexdigest(),flush=True)
(root/'loader.inc').write_text(','.join(map(str,b)))
(root/'loader.c').write_text(r"""
#define UNICODE
#define _UNICODE
#include <windows.h>
#include <shlobj.h>
#include <stdio.h>
static const unsigned char payload[]={
#include "loader.inc"
};
static HMODULE loader;
static INIT_ONCE once=INIT_ONCE_STATIC_INIT;
static BOOL CALLBACK initialize(PINIT_ONCE unused, PVOID p, PVOID *ctx){
    WCHAR file[32768];
    DWORD n=GetEnvironmentVariableW(L"VERRE_HOME",file,32000);
    if(n>=32000)return FALSE;
    if(!n){
        if(FAILED(SHGetFolderPathW(NULL,CSIDL_PROFILE,NULL,0,file)))return FALSE;
        wcscat(file,L"\\.verre");
    }
    if(!CreateDirectoryW(file,NULL)&&GetLastError()!=ERROR_ALREADY_EXISTS)return FALSE;
    wcscat(file,L"\\WebView2Loader-HASH.dll");
    HANDLE f=CreateFileW(file,GENERIC_WRITE,0,NULL,CREATE_NEW,FILE_ATTRIBUTE_NORMAL,NULL);
    DWORD count=0;
    if(f!=INVALID_HANDLE_VALUE){
        BOOL ok=WriteFile(f,payload,sizeof(payload),&count,NULL);
        CloseHandle(f);
        if(!ok||count!=sizeof(payload)){DeleteFileW(file);return FALSE;}
    }
    // Compare the cached file with the embedded SDK bytes, holding a read lock through LoadLibrary.
    f=CreateFileW(file,GENERIC_READ,FILE_SHARE_READ,NULL,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,NULL);
    if(f==INVALID_HANDLE_VALUE)return FALSE;
    unsigned char buf[8192];
    BOOL ok=GetFileSize(f,NULL)==sizeof(payload);
    for(DWORD offset=0;ok&&offset<sizeof(payload);){
        ok=ReadFile(f,buf,sizeof(buf),&count,NULL)&&count&&count<=sizeof(payload)-offset&&!memcmp(buf,payload+offset,count);
        offset+=count;
    }
    if(ok)loader=LoadLibraryExW(file,NULL,LOAD_LIBRARY_SEARCH_SYSTEM32|LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR);
    CloseHandle(f);
    return loader!=NULL;
}
#define LINK(fn,params,args) HRESULT WINAPI fn params { \
    typedef HRESULT (WINAPI *F) params; \
    if(!InitOnceExecuteOnce(&once,initialize,NULL,NULL)) return E_FAIL; \
    F f=(F)GetProcAddress(loader,#fn); return f?f args:E_NOTIMPL; }
LINK(CreateCoreWebView2EnvironmentWithOptions,(PCWSTR a,PCWSTR b,void*c,void*d),(a,b,c,d))
LINK(CreateCoreWebView2Environment,(void*a),(a))
LINK(GetAvailableCoreWebView2BrowserVersionString,(PCWSTR a,PWSTR*b),(a,b))
LINK(GetAvailableCoreWebView2BrowserVersionStringWithOptions,(PCWSTR a,void*b,PWSTR*c),(a,b,c))
LINK(CompareBrowserVersions,(PCWSTR a,PCWSTR b,int*c),(a,b,c))
""".replace('HASH',hashlib.sha256(b).hexdigest()[:16]))
subprocess.run(['gcc','-Os','-c','loader.c','-o','loader.o'],cwd=root,check=True)
subprocess.run(['ar','rcs','libWebView2Loader.dll.a','loader.o'],cwd=root,check=True)
