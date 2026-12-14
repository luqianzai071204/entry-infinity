cmake_minimum_required(VERSION 3.22.1)
project(ei_llama CXX C)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# --- llama.cpp build knobs (Android, arm64, CPU backend only for now) ---
set(LLAMA_BUILD_TESTS      OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_EXAMPLES   OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_TOOLS      OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_SERVER     OFF CACHE BOOL "" FORCE)
set(LLAMA_BUILD_COMMON     OFF CACHE BOOL "" FORCE)
set(LLAMA_CURL             OFF CACHE BOOL "" FORCE)
set(BUILD_SHARED_LIBS      OFF CACHE BOOL "" FORCE)
set(GGML_NATIVE            OFF CACHE BOOL "" FORCE)
set(GGML_OPENMP            OFF CACHE BOOL "" FORCE)
set(GGML_VULKAN            OFF CACHE BOOL "" FORCE)
set(GGML_CCACHE            OFF CACHE BOOL "" FORCE)
# Snapdragon 8 Gen 3 (Cortex-X4/A720/A520) supports dotprod + i8mm
set(GGML_CPU_ARM_ARCH      "armv8.2-a+dotprod+i8mm" CACHE STRING "" FORCE)

# x86_64（模拟器 / Docker 版）：交叉编译时 ggml 默认把 AVX/AVX2 全关掉，
# 只剩 SSE2 的 kernel，实测 prefill 只有 17 tok/s。这里显式打开，
# 目标只给模拟器和自用机器，默认它们都有 AVX2。
if (CMAKE_SYSTEM_PROCESSOR MATCHES "x86_64|AMD64|amd64")
  set(GGML_SSE42 ON CACHE BOOL "" FORCE)
  set(GGML_AVX   ON CACHE BOOL "" FORCE)
  set(GGML_AVX2  ON CACHE BOOL "" FORCE)
  set(GGML_FMA   ON CACHE BOOL "" FORCE)
  set(GGML_F16C  ON CACHE BOOL "" FORCE)
endif()

add_subdirectory(${CMAKE_CURRENT_SOURCE_DIR}/llama.cpp
                 ${CMAKE_CURRENT_BINARY_DIR}/llama.cpp.build
                 EXCLUDE_FROM_ALL)

add_library(ei_llama SHARED ei_llama.cpp)
target_link_libraries(ei_llama PRIVATE llama ggml log)
target_compile_options(ei_llama PRIVATE -Wno-deprecated-declarations -O3 -fvisibility=hidden)
target_link_options(ei_llama PRIVATE "-Wl,--gc-sections")
