cmake_minimum_required(VERSION 3.20)

# A Node addon leaves napi_* undefined: the node executable exports them when it loads the
# addon. The OHOS toolchain passes --no-undefined unless this is set before project().
set(OHOS_ALLOW_UNDEFINED_SYMBOLS ON CACHE BOOL "Resolve napi symbols from the node executable" FORCE)

project(pty_ohos CXX)

set(NODE_INCLUDE "$ENV{HOME}/.harmonybrew/Cellar/node/26.13.1/include/node" CACHE PATH "Directory holding node_api.h")
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

add_library(pty_ohos SHARED src/pty_bridge.cpp)
target_include_directories(pty_ohos PRIVATE "${NODE_INCLUDE}")

# createRequire('../build/pty.node') in the shim expects exactly this name.
set_target_properties(pty_ohos PROPERTIES PREFIX "" SUFFIX ".node" OUTPUT_NAME "pty")
