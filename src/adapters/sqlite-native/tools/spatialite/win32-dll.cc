#include <napi.h>
#include <windows.h>
#include <string>

static const napi_type_tag DLL_COOKIE_TAG = { 0x64626d6370646c6cULL, 0x77696e3332636f6fULL };

Napi::Value AddDllDirectoryPath(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    if (info.Length() < 1 || !info[0].IsString()) {
        Napi::TypeError::New(env, "String expected").ThrowAsJavaScriptException();
        return env.Null();
    }

    std::u16string path_u16 = info[0].As<Napi::String>().Utf16Value();
    if (path_u16.find(u'\0') != std::u16string::npos) {
        Napi::TypeError::New(env, "Null byte in path").ThrowAsJavaScriptException();
        return env.Null();
    }
    LPCWSTR path = reinterpret_cast<LPCWSTR>(path_u16.c_str());

    DLL_DIRECTORY_COOKIE cookie = AddDllDirectory(path);
    if (!cookie) {
        Napi::Error::New(env, "Failed to add DLL directory").ThrowAsJavaScriptException();
        return env.Null();
    }

    // Return the cookie as a type-tagged external pointer
    Napi::External<void> ext = Napi::External<void>::New(env, cookie);
    ext.TypeTag(&DLL_COOKIE_TAG);
    return ext;
}

Napi::Value RemoveDllDirectoryPath(const Napi::CallbackInfo& info) {
    Napi::Env env = info.Env();

    if (info.Length() < 1 || !info[0].IsExternal()) {
        Napi::TypeError::New(env, "External cookie expected").ThrowAsJavaScriptException();
        return env.Null();
    }

    Napi::External<void> ext = info[0].As<Napi::External<void>>();
    if (!ext.CheckTypeTag(&DLL_COOKIE_TAG)) {
        Napi::TypeError::New(env, "Invalid DLL directory cookie").ThrowAsJavaScriptException();
        return env.Null();
    }

    DLL_DIRECTORY_COOKIE cookie = ext.Data();
    BOOL result = RemoveDllDirectory(cookie);

    return Napi::Boolean::New(env, result != 0);
}

Napi::Object Init(Napi::Env env, Napi::Object exports) {
    exports.Set(Napi::String::New(env, "addDllDirectory"),
                Napi::Function::New(env, AddDllDirectoryPath));
    exports.Set(Napi::String::New(env, "removeDllDirectory"),
                Napi::Function::New(env, RemoveDllDirectoryPath));
    return exports;
}

NODE_API_MODULE(win32_dll, Init)
