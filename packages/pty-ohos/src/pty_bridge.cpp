// A minimal node-pty-shaped N-API addon for HarmonyOS: open a PTY, fork/exec the command, and
// stream the master back to JS. The flat interface matches src/binding.ts's PtyBinding.

#include <node_api.h>

#include <atomic>
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <utility>
#include <vector>

#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <sys/ioctl.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <termios.h>
#include <unistd.h>

namespace {

struct Pty {
  int master_fd = -1;
  pid_t child_pid = 0;
  napi_threadsafe_function data_tsfn = nullptr;
  napi_threadsafe_function exit_tsfn = nullptr;
  // The owner (map + close) and the reader thread each hold one reference.
  std::atomic<int> refs{0};
};

std::map<int, Pty*> g_ptys;
std::mutex g_ptys_mutex;

std::string GetString(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok) return {};
  std::string result(length + 1, '\0');
  size_t copied = 0;
  if (napi_get_value_string_utf8(env, value, result.data(), result.size(), &copied) != napi_ok) return {};
  result.resize(copied);
  return result;
}

std::vector<std::string> GetStringArray(napi_env env, napi_value value) {
  uint32_t length = 0;
  std::vector<std::string> result;
  if (napi_get_array_length(env, value, &length) != napi_ok) return result;
  result.reserve(length);
  for (uint32_t i = 0; i < length; ++i) {
    napi_value element = nullptr;
    if (napi_get_element(env, value, i, &element) != napi_ok) break;
    result.push_back(GetString(env, element));
  }
  return result;
}

// The shim sends "KEY=VALUE\n" lines; undefined values were already dropped there.
void ParseEnv(const std::string& block, std::vector<std::pair<std::string, std::string>>& entries) {
  size_t start = 0;
  while (start < block.size()) {
    size_t end = block.find('\n', start);
    if (end == std::string::npos) end = block.size();
    std::string line = block.substr(start, end - start);
    size_t separator = line.find('=');
    if (separator != std::string::npos && separator > 0) {
      entries.emplace_back(line.substr(0, separator), line.substr(separator + 1));
    }
    start = end + 1;
  }
}

ssize_t WriteAll(int fd, const char* data, size_t length) {
  size_t written = 0;
  while (written < length) {
    ssize_t n = write(fd, data + written, length - written);
    if (n < 0) {
      if (errno == EINTR) continue;
      return -1;
    }
    written += static_cast<size_t>(n);
  }
  return static_cast<ssize_t>(written);
}

void ReleasePty(Pty* pty) {
  if (pty->refs.fetch_sub(1) == 1) delete pty;
}

void CallData(napi_env env, napi_value js_callback, void* /*context*/, void* data) {
  std::unique_ptr<std::string> chunk(static_cast<std::string*>(data));
  if (env == nullptr || !chunk) return;
  napi_value value = nullptr;
  if (napi_create_string_utf8(env, chunk->data(), chunk->size(), &value) != napi_ok) return;
  napi_value global = nullptr;
  napi_get_global(env, &global);
  napi_call_function(env, global, js_callback, 1, &value, nullptr);
}

void CallExit(napi_env env, napi_value js_callback, void* /*context*/, void* data) {
  std::unique_ptr<int> code(static_cast<int*>(data));
  if (env == nullptr || !code) return;
  napi_value value = nullptr;
  if (napi_create_int32(env, *code, &value) != napi_ok) return;
  napi_value global = nullptr;
  napi_get_global(env, &global);
  napi_call_function(env, global, js_callback, 1, &value, nullptr);
}

// A read can end inside a UTF-8 sequence. Return the length that ends on a character boundary,
// inspecting at most the last 3 bytes (the most a 4-byte sequence can leave incomplete).
size_t CompletePrefix(const std::string& data) {
  size_t length = data.size();
  size_t back = length < 3 ? length : 3;
  for (size_t i = 0; i < back; ++i) {
    unsigned char byte = static_cast<unsigned char>(data[length - 1 - i]);
    if ((byte & 0xC0) == 0x80) continue;  // continuation byte: keep looking for the lead
    size_t needed;
    if (byte < 0x80) needed = 1;
    else if ((byte & 0xE0) == 0xC0) needed = 2;
    else if ((byte & 0xF0) == 0xE0) needed = 3;
    else if ((byte & 0xF8) == 0xF0) needed = 4;
    else return length;  // invalid lead: let the decoder replace it, do not hold it back
    size_t have = i + 1;
    return have < needed ? length - have : length;
  }
  return length;
}

void* ReadThread(void* arg) {
  auto* pty = static_cast<Pty*>(arg);
  char buffer[4096];
  std::string pending;

  auto dispatch = [pty](const char* data, size_t length) {
    if (length == 0) return true;
    auto* chunk = new std::string(data, length);
    if (napi_call_threadsafe_function(pty->data_tsfn, chunk, napi_tsfn_blocking) != napi_ok) {
      delete chunk;
      return false;
    }
    return true;
  };

  for (;;) {
    ssize_t n = read(pty->master_fd, buffer, sizeof(buffer));
    if (n > 0) {
      pending.append(buffer, static_cast<size_t>(n));
      size_t complete = CompletePrefix(pending);
      if (!dispatch(pending.data(), complete)) break;
      pending.erase(0, complete);
      continue;
    }
    if (n < 0 && errno == EINTR) continue;
    break;
  }
  // An incomplete tail at exit is the child's error; flush it rather than hide it.
  dispatch(pending.data(), pending.size());

  // The reader sees EOF/EIO when the child's side is gone, so this is where the status is reaped.
  int status = 0;
  pid_t reaped = 0;
  do {
    reaped = waitpid(pty->child_pid, &status, 0);
  } while (reaped < 0 && errno == EINTR);

  int exit_code = -1;
  if (reaped == pty->child_pid) {
    if (WIFEXITED(status)) exit_code = WEXITSTATUS(status);
    else if (WIFSIGNALED(status)) exit_code = 128 + WTERMSIG(status);
  }
  auto* code = new int(exit_code);
  if (napi_call_threadsafe_function(pty->exit_tsfn, code, napi_tsfn_blocking) != napi_ok) delete code;

  napi_release_threadsafe_function(pty->data_tsfn, napi_tsfn_release);
  napi_release_threadsafe_function(pty->exit_tsfn, napi_tsfn_release);
  ReleasePty(pty);
  return nullptr;
}

Pty* FindPty(int fd) {
  auto it = g_ptys.find(fd);
  return it == g_ptys.end() ? nullptr : it->second;
}

napi_value Throw(napi_env env, const char* code, const std::string& message) {
  napi_throw_error(env, code, message.c_str());
  return nullptr;
}

napi_value Connect(napi_env env, napi_callback_info info) {
  size_t argc = 8;
  napi_value args[8] = {};
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 8) return Throw(env, "EINVAL", "connect expects 8 arguments");

  napi_valuetype data_type = napi_undefined;
  napi_valuetype exit_type = napi_undefined;
  napi_typeof(env, args[6], &data_type);
  napi_typeof(env, args[7], &exit_type);
  if (data_type != napi_function || exit_type != napi_function) {
    return Throw(env, "EINVAL", "connect expects onData and onExit functions");
  }

  std::string file = GetString(env, args[0]);
  if (file.empty()) return Throw(env, "EINVAL", "connect expects a program");
  std::vector<std::string> arg_values = GetStringArray(env, args[1]);
  std::string cwd = GetString(env, args[2]);
  int32_t cols = 80;
  int32_t rows = 24;
  napi_get_value_int32(env, args[3], &cols);
  napi_get_value_int32(env, args[4], &rows);
  std::string env_block = GetString(env, args[5]);

  std::vector<std::pair<std::string, std::string>> env_entries;
  ParseEnv(env_block, env_entries);

  int master = posix_openpt(O_RDWR | O_NOCTTY);
  if (master < 0) master = open("/dev/ptmx", O_RDWR | O_NOCTTY);
  if (master < 0) return Throw(env, "EPTY", std::string("posix_openpt failed: ") + std::strerror(errno));
  if (grantpt(master) != 0 || unlockpt(master) != 0) {
    int error = errno;
    close(master);
    return Throw(env, "EPTY", std::string("grantpt/unlockpt failed: ") + std::strerror(error));
  }
  char* slave_name = ptsname(master);
  if (slave_name == nullptr) {
    close(master);
    return Throw(env, "EPTY", "ptsname failed");
  }
  std::string slave_path(slave_name);

  // Set the size before fork so the child inherits it; resize updates it later.
  struct winsize size = {};
  size.ws_col = static_cast<unsigned short>(cols > 0 ? cols : 80);
  size.ws_row = static_cast<unsigned short>(rows > 0 ? rows : 24);
  ioctl(master, TIOCSWINSZ, &size);

  std::vector<char*> argv;
  argv.reserve(arg_values.size() + 2);
  argv.push_back(file.data());
  for (auto& argument : arg_values) argv.push_back(argument.data());
  argv.push_back(nullptr);

  pid_t pid = fork();
  if (pid < 0) {
    int error = errno;
    close(master);
    return Throw(env, "EFORK", std::string("fork failed: ") + std::strerror(error));
  }

  if (pid == 0) {
    close(master);
    setsid();
    int slave = open(slave_path.c_str(), O_RDWR);
    if (slave < 0) _exit(127);
    ioctl(slave, TIOCSCTTY, 0);

    struct termios attributes = {};
    if (tcgetattr(slave, &attributes) == 0) {
      attributes.c_oflag |= OPOST | ONLCR;
      tcsetattr(slave, TCSANOW, &attributes);
    }

    dup2(slave, STDIN_FILENO);
    dup2(slave, STDOUT_FILENO);
    dup2(slave, STDERR_FILENO);
    if (slave > STDERR_FILENO) close(slave);

    if (!cwd.empty()) chdir(cwd.c_str());
    // node-pty replaces the environment: variables the daemon removed must not leak from environ.
    clearenv();
    for (const auto& entry : env_entries) setenv(entry.first.c_str(), entry.second.c_str(), 1);
    setenv("TERM", "xterm-256color", 0);

    execvp(file.data(), argv.data());
    _exit(127);
  }

  auto* pty = new Pty();
  pty->master_fd = master;
  pty->child_pid = pid;
  pty->refs.store(2);

  napi_value data_name = nullptr;
  napi_value exit_name = nullptr;
  napi_create_string_utf8(env, "pty-data", NAPI_AUTO_LENGTH, &data_name);
  napi_create_string_utf8(env, "pty-exit", NAPI_AUTO_LENGTH, &exit_name);

  bool created = napi_create_threadsafe_function(env, args[6], nullptr, data_name, 0, 1, nullptr, nullptr, nullptr, CallData, &pty->data_tsfn) == napi_ok;
  created = created && napi_create_threadsafe_function(env, args[7], nullptr, exit_name, 0, 1, nullptr, nullptr, nullptr, CallExit, &pty->exit_tsfn) == napi_ok;
  if (!created) {
    if (pty->data_tsfn != nullptr) napi_release_threadsafe_function(pty->data_tsfn, napi_tsfn_abort);
    if (pty->exit_tsfn != nullptr) napi_release_threadsafe_function(pty->exit_tsfn, napi_tsfn_abort);
    close(master);
    kill(pid, SIGHUP);
    waitpid(pid, nullptr, WNOHANG);
    delete pty;
    return Throw(env, "ETSFN", "napi_create_threadsafe_function failed");
  }

  pthread_t reader;
  if (pthread_create(&reader, nullptr, ReadThread, pty) != 0) {
    napi_release_threadsafe_function(pty->data_tsfn, napi_tsfn_abort);
    napi_release_threadsafe_function(pty->exit_tsfn, napi_tsfn_abort);
    close(master);
    kill(pid, SIGHUP);
    waitpid(pid, nullptr, WNOHANG);
    delete pty;
    return Throw(env, "ETHREAD", "pthread_create failed");
  }
  pthread_detach(reader);

  {
    std::lock_guard<std::mutex> lock(g_ptys_mutex);
    g_ptys[master] = pty;
  }

  napi_value result = nullptr;
  napi_value fd_value = nullptr;
  napi_value pid_value = nullptr;
  napi_create_object(env, &result);
  napi_create_int32(env, master, &fd_value);
  napi_create_int32(env, static_cast<int32_t>(pid), &pid_value);
  napi_set_named_property(env, result, "fd", fd_value);
  napi_set_named_property(env, result, "pid", pid_value);
  return result;
}

napi_value Write(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2] = {};
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  int32_t fd = -1;
  if (argc < 2 || napi_get_value_int32(env, args[0], &fd) != napi_ok) return nullptr;

  std::string data = GetString(env, args[1]);
  if (data.empty()) return nullptr;

  std::lock_guard<std::mutex> lock(g_ptys_mutex);
  Pty* pty = FindPty(fd);
  if (pty != nullptr) WriteAll(pty->master_fd, data.data(), data.size());
  return nullptr;
}

napi_value Resize(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value args[3] = {};
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  int32_t fd = -1;
  int32_t cols = 80;
  int32_t rows = 24;
  if (argc < 3 || napi_get_value_int32(env, args[0], &fd) != napi_ok) return nullptr;
  napi_get_value_int32(env, args[1], &cols);
  napi_get_value_int32(env, args[2], &rows);

  std::lock_guard<std::mutex> lock(g_ptys_mutex);
  Pty* pty = FindPty(fd);
  if (pty == nullptr) return nullptr;
  struct winsize size = {};
  size.ws_col = static_cast<unsigned short>(cols > 0 ? cols : 80);
  size.ws_row = static_cast<unsigned short>(rows > 0 ? rows : 24);
  ioctl(pty->master_fd, TIOCSWINSZ, &size);
  return nullptr;
}

napi_value Close(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1] = {};
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  int32_t fd = -1;
  if (argc < 1 || napi_get_value_int32(env, args[0], &fd) != napi_ok) return nullptr;

  Pty* pty = nullptr;
  {
    std::lock_guard<std::mutex> lock(g_ptys_mutex);
    auto it = g_ptys.find(fd);
    if (it != g_ptys.end()) {
      pty = it->second;
      g_ptys.erase(it);
    }
  }
  if (pty == nullptr) return nullptr;

  close(pty->master_fd);
  // M0 closes rather than signalling; the hangup lets the shell and its foreground group leave.
  if (pty->child_pid > 0) kill(pty->child_pid, SIGHUP);
  ReleasePty(pty);
  return nullptr;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor properties[] = {
      {"connect", nullptr, Connect, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"write", nullptr, Write, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"resize", nullptr, Resize, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(properties) / sizeof(properties[0]), properties);
  return exports;
}

}  // namespace

// Symbol-based registration: the node executable finds these exports without napi_module_register.
NAPI_MODULE(pty_ohos, Init)
