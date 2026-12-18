#pragma once
#include "CoreMinimal.h"
#include "Rules/LLLamps.h"

/**
 * 하루 단위 전체 저장. 그날을 시작하는 순간의 규칙 상태를 그대로 적는다.
 * 하루 안의 일(거미, 빈것과의 실랑이)은 저장하지 않는다. 그만두면 그날 처음부터 다시 한다.
 * 어둠에 울려 퍼진 대답(Answered)도 저장한다.
 */
struct FLLSave
{
	int32 Day = 0;                 // 2: 이튿날 저녁 직전, 3: 사흘째 아침
	int32 Seed = 0;
	float BendFrom = 1e9f, BendAmp = 0;
	bool bLookedBack = false;
	FString JournalFile;
	FLLLamps Rules;

	FString ToString() const;
	/** 틀린 곳이 하나라도 있으면 거짓을 돌려주고 자기는 바꾸지 않는다. */
	bool FromString(const FString& Text, FString& OutError);

	static FString Path();
	bool Write() const;
	static bool Read(FLLSave& Out, FString& OutError);
	static void Remove();
	static int32 PeekDay();        // 저장이 없거나 읽을 수 없으면 0
};
